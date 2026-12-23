// Connects with a pasted token, and over a Tailscale name and a local network address.
// Both are pointed at this computer inside Chrome only, so the test server stays closed to the network.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright-core';

const HOME = 'http://127.0.0.1:8093';
const TAILSCALE = 'tip-in-test.tail0000.ts.net';
const LAN = '192.168.250.7';
const EXTENSION = resolve('.output/e2e/chrome-mv3');
const step = (name) => process.stdout.write(`ok  ${name}\n`);
const site = createServer((_, res) => res.setHeader('content-type', 'text/html').end('<title>Seaweed</title><p id=quote>Light does the drawing.'));
await new Promise((done) => site.listen(8094, '127.0.0.1', done));
const profile = mkdtempSync(join(tmpdir(), 'tip-in-connect-'));
const context = await chromium.launchPersistentContext(profile, {
  executablePath: process.env.CHROME,
  headless: process.env.HEADED !== '1',
  args: [
    `--disable-extensions-except=${EXTENSION}`,
    `--load-extension=${EXTENSION}`,
    `--host-resolver-rules=MAP ${TAILSCALE} 127.0.0.1, MAP ${LAN} 127.0.0.1`,
  ],
});
context.setDefaultTimeout(10_000);
const sessions = [];

async function until(what, check) {
  for (let i = 0; i < 100; i++) {
    const value = await check();
    if (value) return value;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`Timed out: ${what}`);
}

async function asPerson(session, path, method = 'GET', body) {
  const response = await fetch(`${HOME}/api/leafen/v1${path}`, {
    method,
    headers: { authorization: session, 'content-type': 'application/json' },
    body: body && JSON.stringify(body),
  });
  assert.ok(response.ok, `${method} ${path} ${response.status}`);
  return response.status === 204 ? null : response.json();
}

/** Leafen keeps a login for each address. */
async function logIn(origin) {
  const page = await context.newPage();
  let session;
  page.on('request', async (request) => {
    session ??= (await request.allHeaders()).authorization;
  });
  const code = execFileSync('docker', ['compose', '-f', 'dev/compose.yaml', 'exec', '-T', 'leafen', 'leafen', 'account', 'device-code', '--name', 'Test Person'], { encoding: 'utf8' });
  // Leafen names the address it was last reached at, so only the path counts.
  await page.goto(origin + new URL(/http:\/\/\S+/.exec(code)[0]).pathname);
  await until('login', () => session);
  sessions.push(session);
  await page.waitForFunction(() => !document.body.innerText.includes('Log in with a code'));
  await page.close();
  return session;
}

try {
  const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'));
  const id = new URL(worker.url()).host;
  const stored = (key) => worker.evaluate(async (k) => (await chrome.storage.local.get(k))[k], key);
  const session = await logIn(HOME);
  const { workspaces } = await asPerson(session, '/bootstrap');
  const setup = await context.newPage();
  await setup.goto(`chrome-extension://${id}/setup.html`);
  const find = async (address) => {
    await setup.locator('#address').fill(address);
    await setup.getByText('Found Leafen').waitFor();
    await setup.getByText('This address is not encrypted').waitFor();
  };
  const disconnect = async () => {
    await setup.getByRole('button', { name: 'Disconnect' }).click();
    await setup.locator('#address').waitFor();
    assert.deepEqual(await worker.evaluate(() => chrome.storage.local.get()), {});
  };

  const made = await asPerson(session, '/mcp/connections', 'POST', {
    requestId: crypto.randomUUID(), clientName: 'Tip-In test', workspaceIds: [workspaces[0].id],
  });
  const token = /lmc_[\w-]{43}/.exec(decodeURIComponent(made.connectionUri))[0];
  await find(`${TAILSCALE}:8093`);
  await setup.getByRole('button', { name: /Paste a token/ }).click();
  const paste = async (text) => {
    await setup.getByLabel('Your Leafen token').fill(text);
    await setup.getByRole('button', { name: 'Connect with this token' }).click();
  };
  await paste(token);
  await setup.getByText('far more than save clips').waitFor();
  assert.deepEqual(await worker.evaluate(() => chrome.storage.local.get()), {});
  step('a token that can do more than save was refused and not kept');

  const { toolGroups } = await asPerson(session, `/mcp/connections/${made.id}/settings`);
  const titled = toolGroups.flatMap(({ tools }) => tools);
  // The two that the setup page names.
  const keep = ['Create Leafen pages', 'Run a Leafen operation or tool'];
  assert.ok(keep.every((title) => titled.some((tool) => tool.title === title)));
  await asPerson(session, `/mcp/connections/${made.id}/settings`, 'PATCH', {
    disabledTools: titled.filter(({ title }) => !keep.includes(title)).map(({ name }) => name),
  });
  await paste(token);
  await setup.getByText('You are ready.').waitFor();
  assert.equal((await stored('account')).reach, 'tailscale');
  step('the token narrowed as the page says connected over a Tailscale name');

  const save = async (count) => {
    const title = `Connect test ${crypto.randomUUID().slice(0, 4)}`;
    const pageId = crypto.randomUUID();
    await asPerson(session, '/pages', 'POST', { requestId: pageId, workspaceId: workspaces[0].id, parentId: '', title, pageId });
    const web = await context.newPage();
    await web.goto('http://127.0.0.1:8094/');
    await web.evaluate(() => getSelection().selectAllChildren(document.querySelector('#quote')));
    await worker.evaluate(async () => {
      const [tab] = await chrome.tabs.query({ url: 'http://127.0.0.1:8094/*' });
      chrome.commands.onCommand.dispatch('save-selection', tab);
    });
    await until('held', () => stored('waiting'));
    const panel = await context.newPage();
    await panel.goto(`chrome-extension://${id}/sidepanel.html`);
    await panel.getByRole('option', { name: title }).click();
    const [tile] = await until('saved', async () => {
      const tiles = (await stored('tiles')) ?? [];
      return tiles.length === count && tiles[0].status !== 'saving' && tiles;
    });
    assert.equal(tile.status, 'saved', tile.problem);
    assert.match((await asPerson(session, `/pages/${pageId}/markdown`)).content, /Light does the drawing/);
    await web.close();
    await panel.close();
  };
  await save(1);
  await setup.bringToFront();
  await disconnect();
  const gone = await fetch(`${HOME}/api/leafen/v1/account/profile`, { headers: { authorization: `Bearer ${token}` } });
  assert.equal(gone.status, 401);
  step('saved with the token, and disconnecting ended it');

  for (const [host, reach] of [[TAILSCALE, 'tailscale'], [LAN, 'local-network']]) {
    await logIn(`http://${host}:8093`);
    await setup.bringToFront();
    await find(`${host}:8093`);
    const approval = context.waitForEvent('page');
    await setup.getByRole('button', { name: 'Approve in Leafen' }).click();
    const consent = await approval;
    await consent.getByText('I know this address and trust it').click();
    await consent.getByRole('button', { name: 'Allow connection' }).click();
    await setup.getByText('You are ready.').waitFor();
    const account = await stored('account');
    assert.deepEqual([account.origin, account.reach], [`http://${host}:8093`, reach]);
    await save(1);
    await setup.bringToFront();
    await disconnect();
    step(`approved, saved and disconnected over ${reach}`);
  }
} finally {
  // Leafen allows an account 25 logins, so each run gives its own back.
  for (const session of sessions) {
    const { sessionId } = JSON.parse(Buffer.from(session.split('.')[1], 'base64url'));
    await asPerson(session, `/account/sessions/${sessionId}`, 'DELETE').catch((error) => process.stderr.write(`Could not log out: ${error.message}\n`));
  }
  await context.close();
  site.close();
  rmSync(profile, { recursive: true, force: true });
}
