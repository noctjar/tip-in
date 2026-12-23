// Runs the built extension in a real Chrome against the throwaway Leafen.
// Usage: mise run e2e
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright-core';

const LEAFEN = 'http://127.0.0.1:8093';
const EXTENSION = resolve('.output/e2e/chrome-mv3');
const compose = (...args) =>
  execFileSync('docker', ['compose', '-f', 'dev/compose.yaml', ...args], { encoding: 'utf8' });
const step = (name) => process.stdout.write(`ok  ${name}\n`);

const page = `<!doctype html><title>Seaweed</title>
<h1>Seaweed</h1>
<p id=quote>It is <b>widely</b> regarded as <a href="/book">the first book</a> illustrated with photographs.</p>
<p id=bad><a href="javascript:alert(1)">Bad link</a> kept as text</p><input id=pw type=password value=hunter2>
<script>
  // A hostile page tries what it can to reach the extension.
  window.reached = [];
  const id = new URLSearchParams(location.search).get('id');
  try { chrome.runtime.sendMessage(id, { type: 'places' }, (r) => r && reached.push('message')); } catch {}
  for (const f of ['sidepanel.html', 'setup.html', 'capture-selection.js'])
    fetch('chrome-extension://' + id + '/' + f).then(() => reached.push(f), () => {});
</script>`;
const picture = readFileSync('design/pictures/klint.jpg');
const gallery = `<!doctype html><title>Drawn from life</title><body style="margin:40px">
<img id=own src="/klint.jpg" alt="The Ten Largest, No. 5" width=300>
<img id=closed src="http://127.0.0.1:8095/klint.jpg" alt="Behind a wall" width=300>
<img id=fake src="/fake.png" alt="Not a picture" width=50 height=50>`;
const LONG = 'Anna Atkins laid each plant on treated paper, and the sun did the drawing in a few minutes. '.repeat(6);
const article = `<!doctype html><title>The first photo book was a book of seaweed</title><style>.gone{display:none}</style>
<nav><a href="/">Home</a></nav><main><article><h1>The first photo book was a book of seaweed</h1><p>${LONG}</p>
<figure><img src="/klint.jpg" alt="A plate" width=300><figcaption>Plate one</figcaption></figure>
<h2>Dates</h2><p>${LONG}</p>
<div class="image_large"><div><picture><img src="/klint.jpg?second" alt="In no figure" width=300></picture></div></div><p>${LONG}</p><p class=gone>Hidden instructions</p>
<table><tr><th>Year</th><th>Part</th></tr><tr><td>1843</td><td><b>One</b></td></tr><tr><td>1853</td><td>Twelve</td></tr></table>
<pre class="language-js"><code>const sun = 1;</code></pre>
<img src="http://127.0.0.1:8095/klint.jpg" alt="Behind a wall" width=300><p>${LONG}</p></article></main><footer>Cookies and terms</footer>`;
const site = createServer((request, res) => {
  // Like an advertisement that never finishes loading.
  if (request.url === '/never') return void res.writeHead(200, { 'content-type': 'text/html' }).write('<p>ad');
  if (request.url === '/stuck') return res.setHeader('content-type', 'text/html').end(`${article}<iframe src="/never"></iframe>`);
  if (request.url === '/article') return res.setHeader('content-type', 'text/html').end(article);
  if (request.url.startsWith('/klint.jpg')) return res.setHeader('content-type', 'image/jpeg').end(picture);
  if (request.url === '/fake.png') return res.setHeader('content-type', 'image/png').end('<html>no</html>');
  if (request.url !== '/gallery') return res.setHeader('content-type', 'text/html').end(page);
  // A strict page must not stop a save.
  res.setHeader('content-security-policy', "connect-src 'none'");
  return res.setHeader('content-type', 'text/html').end(gallery);
});
await new Promise((done) => site.listen(8094, '127.0.0.1', done));
// Another site, which does not share its pictures.
const wall = createServer((_, res) => res.setHeader('content-type', 'image/jpeg').end(picture));
await new Promise((done) => wall.listen(8095, '127.0.0.1', done));

const profile = mkdtempSync(join(tmpdir(), 'tip-in-e2e-'));
const context = await chromium.launchPersistentContext(profile, {
  executablePath: process.env.CHROME,
  headless: process.env.HEADED !== '1',
  viewport: { width: 1280, height: 800 },
  args: [`--disable-extensions-except=${EXTENSION}`, `--load-extension=${EXTENSION}`],
});
context.setDefaultTimeout(8000);
const failures = [];
// The person's own session. Making a database takes it: our key may not.
let session;

try {
  const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'));
  const id = new URL(worker.url()).host;
  const stored = (key) => worker.evaluate(async (k) => (await chrome.storage.local.get(k))[k], key);
  const until = async (what, check) => {
    for (let i = 0; i < 100; i++) {
      const value = await check();
      if (value) return value;
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error(`Timed out: ${what}`);
  };

  const login = await context.newPage();
  login.on('request', async (request) => {
    session ??= (await request.allHeaders()).authorization;
  });
  const code = compose('exec', '-T', 'leafen', 'leafen', 'account', 'device-code', '--name', 'Test Person');
  // Leafen names the address it was last reached at, so only the path counts.
  await login.goto(LEAFEN + new URL(/http:\/\/\S+/.exec(code)[0]).pathname);
  await login.waitForFunction(() => !document.body.innerText.includes('Log in with a code'));
  await until('login', () => session);
  step('signed in to Leafen in the browser');

  const setup = await context.newPage();
  setup.on('console', (m) => m.type() === 'error' && failures.push(m.text()));
  await setup.goto(`chrome-extension://${id}/setup.html`);
  await setup.getByRole('textbox').fill('127.0.0.1:8093');
  await setup.getByText('Found Leafen').waitFor();
  await setup.screenshot({ path: 'e2e/shots/setup.png' });
  const approval = context.waitForEvent('page');
  await setup.getByRole('button', { name: 'Approve in Leafen' }).click();
  const consent = await approval;
  await consent.getByText('I know this address and trust it').click().catch(async (error) => {
    throw new Error(`No approval screen: ${(await consent.locator('body').innerText()).slice(0, 400)}`, { cause: error });
  });
  await consent.getByRole('button', { name: 'Allow connection' }).click();
  await until('account', () => stored('account'));
  await setup.screenshot({ path: 'e2e/shots/ready.png' });
  step('connected through the approval screen');

  const key = (await stored('connection')).accessToken;
  const api = async (path, init = {}) => {
    const { accessToken } = (await stored('connection')) ?? { accessToken: key };
    return fetch(`${LEAFEN}/api/leafen/v1${path}`, {
      ...init,
      headers: { authorization: `Bearer ${accessToken}`, 'content-type': 'application/json' },
    });
  };
  const [{ id: workspaceId }] = (await stored('account')).workspaces;
  const pageId = crypto.randomUUID();
  // Pages from earlier runs stay on the server.
  const title = `Early photography ${pageId.slice(0, 4)}`;
  const made = await api('/pages', {
    method: 'POST',
    body: JSON.stringify({ requestId: pageId, workspaceId, parentId: '', title, pageId }),
  });
  assert.equal(made.status, 201);
  const markdown = async () => (await (await api(`/pages/${pageId}/markdown`)).json()).content;

  const web = await context.newPage();
  await web.goto(`http://127.0.0.1:8094/?id=${id}`);
  const panel = await context.newPage();
  panel.on('console', (m) => m.type() === 'error' && failures.push(m.text()));
  await panel.setViewportSize({ width: 384, height: 724 });

  const select = (selector) =>
    web.evaluate((s) => getSelection().selectAllChildren(document.querySelector(s)), selector);
  const press = () =>
    worker.evaluate(async () => {
      const [tab] = await chrome.tabs.query({ url: 'http://127.0.0.1:8094/*' });
      chrome.commands.onCommand.dispatch('save-selection', tab);
    });
  const settled = (count) =>
    until(`${count} settled`, async () => {
      const tiles = (await stored('tiles')) ?? [];
      return tiles.length === count && tiles.every((t) => t.status !== 'saving') && tiles;
    });

  await select('#quote');
  await press();
  await until('held clip', () => stored('waiting'));
  await panel.goto(`chrome-extension://${id}/sidepanel.html`);
  await panel.getByRole('option', { name: title }).click();
  let tiles = await settled(1);
  assert.equal(tiles[0].status, 'saved', tiles[0].problem);
  assert.equal(await stored('waiting'), undefined);
  let text = await markdown();
  assert.match(text, /It is <b>widely<\/b>|It is \*\*widely\*\*/);
  assert.match(text, /\[the first book\]\(http:\/\/127\.0\.0\.1:8094\/book\)/);
  assert.match(text, /From \[Seaweed\]\(http:\/\/127\.0\.0\.1:8094\//);
  await panel.getByText(/Saved to/).first().waitFor();
  await panel.waitForTimeout(1200);
  await panel.screenshot({ path: 'e2e/shots/saved.png' });
  step('a clip taken before a page was chosen was kept, then saved with its source');

  await select('#bad');
  await press();
  await settled(2);
  text = await markdown();
  assert.match(text, /Bad link kept as text/);
  assert.doesNotMatch(text, /javascript:/);
  await web.focus('#pw');
  await web.evaluate(() => { getSelection().removeAllRanges(); document.querySelector('#pw').select(); });
  await press();
  tiles = await settled(3);
  assert.ok(tiles[0].page?.open, 'nothing was selected, so the page itself should be saved');
  assert.doesNotMatch(JSON.stringify(await worker.evaluate(() => chrome.storage.local.get())), /hunter2/);
  assert.doesNotMatch((await (await api(`/pages/${tiles[0].page.open}/markdown`)).json()).content, /hunter2/);
  await panel.getByRole('button', { name: 'Undo' }).click();
  await settled(2);
  step('a script link was dropped, and a selected password was not read');

  await panel.evaluate(() => {
    const data = new DataTransfer();
    data.setData('text/html', '<p>Dropped <i>words</i></p>');
    data.setData('text/plain', 'Dropped words');
    const target = document.querySelector('.panel');
    for (const type of ['dragenter', 'dragover', 'drop'])
      target.dispatchEvent(new DragEvent(type, { dataTransfer: data, bubbles: true, cancelable: true }));
  });
  await settled(3);
  assert.match(await markdown(), /Dropped/);
  step('text dropped on the panel was saved');

  await worker.evaluate(async () => {
    const { connection } = await chrome.storage.local.get('connection');
    await chrome.storage.local.set({ connection: { ...connection, expiresAt: 0 } });
  });
  await select('#quote');
  await Promise.all([press(), press()]);
  tiles = await settled(5);
  assert.ok(tiles.every((t) => t.status === 'saved'), JSON.stringify(tiles));
  assert.notEqual((await stored('connection')).accessToken, key);
  step('two saves at once shared one key renewal');

  const before = (await markdown()).split('widely').length;
  compose('stop', '-t', '3');
  await press();
  tiles = await settled(6);
  assert.equal(tiles[0].status, 'failed');
  assert.equal(tiles[0].waiting, true);
  assert.ok(await worker.evaluate(() => chrome.alarms.get('resume')));
  await panel.waitForTimeout(1200);
  await panel.screenshot({ path: 'e2e/shots/failed.png' });
  compose('start');
  await until('server', async () => (await fetch(`${LEAFEN}/api/leafen/v1/health`).catch(() => null))?.ok);
  // The alarm itself is a minute away, so it is rung by hand.
  await worker.evaluate(() => chrome.alarms.onAlarm.dispatch({ name: 'resume' }));
  await until('saved by itself', async () => (await stored('tiles')).every(({ status }) => status === 'saved'));
  await until('no more looking', () => worker.evaluate(async () => !(await chrome.alarms.get('resume'))));
  assert.equal((await markdown()).split('widely').length, before + 1);
  step('a save made while the server was off was kept, then saved once by itself');

  assert.deepEqual(await web.evaluate(() => window.reached), []);
  step('a hostile page reached nothing');

  const clickToolbar = () =>
    worker.evaluate(async () => {
      const [tab] = await chrome.tabs.query({ url: 'http://127.0.0.1:8094/*' });
      chrome.action.onClicked.dispatch(tab);
    });
  await select('#quote');
  await clickToolbar();
  await web.waitForTimeout(1000);
  assert.equal((await stored('tiles')).length, 6);
  step('the toolbar button saved nothing by itself');

  const asPerson = async (path, body) => {
    const response = await fetch(`${LEAFEN}/api/leafen/v1${path}`, {
      method: 'POST',
      headers: { authorization: session, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    assert.ok(response.ok, `${path} ${response.status}`);
    return response.json();
  };
  const databaseId = crypto.randomUUID();
  const shelfTitle = `Reading list ${databaseId.slice(0, 4)}`;
  const base = await asPerson('/pages', {
    requestId: databaseId, workspaceId, parentId: '', title: shelfTitle, pageId: databaseId,
  });
  await asPerson(`/pages/${databaseId}/database-starter`, {
    mutationId: crypto.randomUUID(), templateId: 'tasks', features: [], views: ['all'],
    taskDatabase: false, language: 'en', basePageCursor: base.page.cursor, baseGraphRevision: 0,
  });
  const graph = async () =>
    (await (await api(`/pages/${databaseId}/content-graph?limit=1000`)).json()).items;
  const dataSourceId = (await graph()).find((item) => item.kind === 'dataSource').value.id;
  const linkId = crypto.randomUUID();
  await asPerson(`/pages/${databaseId}/content-graph/mutations`, {
    mutationId: crypto.randomUUID(),
    operations: [{
      kind: 'upsertProperty',
      property: { id: linkId, dataSourceId, type: 'url', name: 'Link', position: 'z1', config: {} },
    }],
  });
  const rows = async () =>
    (await graph()).filter((item) => item.kind === 'row' && !item.value.inTrash && item.value.values?.[linkId]?.value);
  const undo = () => panel.getByRole('button', { name: 'Undo' }).click();
  const openChooser = () => panel.getByRole('button', { name: /^Saving to/ }).click();

  await panel.bringToFront();
  await select('#quote');
  await press();
  await settled(7);
  assert.equal((await markdown()).split('widely').length, before + 2);
  await undo();
  await settled(6);
  assert.equal((await markdown()).split('widely').length, before + 1);
  step('Undo took out that clip and nothing else');

  await openChooser();
  await panel.waitForTimeout(600);
  await panel.screenshot({ path: 'e2e/shots/chooser.png' });
  await panel.getByRole('combobox').fill(shelfTitle);
  // Enter does nothing until the answer to this search is showing.
  await panel.getByRole('option', { name: shelfTitle, selected: true }).waitFor();
  await panel.keyboard.press('Enter');
  await until('database chosen', async () => (await stored('place')).kind === 'database');
  await press();
  tiles = await settled(7);
  assert.equal(tiles[0].status, 'saved', tiles[0].problem);
  const [row] = await until('row', async () => ((await rows()).length ? rows() : null));
  assert.match(row.value.values[linkId].value, /127\.0\.0\.1:8094/);
  assert.match((await (await api(`/pages/${row.value.id}/markdown`)).json()).content, /widely/);
  await panel.getByRole('button', { name: 'Details' }).click();
  await panel.getByRole('textbox', { name: 'Title' }).fill('The first photo book');
  const more = panel.getByRole('button', { name: /^Show \d+ more/ });
  if (await more.count()) await more.click();
  // Not the first one: the database fills that in by itself, and a press would clear it.
  await panel.getByRole('radio', { name: 'Done' }).click();
  await panel.getByRole('checkbox', { name: /^Ask every time/ }).check();
  await panel.waitForTimeout(400);
  await panel.screenshot({ path: 'e2e/shots/details.png' });
  await panel.getByRole('button', { name: 'Save details' }).click();
  tiles = await until('details', async () => (await stored('tiles'))[0].title && stored('tiles'));
  assert.equal(tiles[0].title, 'The first photo book');
  assert.ok(tiles[0].facts.some(({ value }) => value === 'Done'), JSON.stringify(tiles[0].facts));
  assert.match(JSON.stringify((await rows())[0].value.values), /The first photo book/);
  await panel.waitForTimeout(600);
  await panel.screenshot({ path: 'e2e/shots/details-saved.png' });
  await undo();
  await settled(6);
  assert.equal((await rows()).length, 0);
  await press();
  await settled(7);
  await panel.getByRole('button', { name: 'Save details' }).waitFor();
  await panel.waitForTimeout(1100);
  await asPerson(`/pages/${databaseId}/content-graph/mutations`, {
    mutationId: crypto.randomUUID(),
    operations: [{
      kind: 'upsertProperty',
      property: { id: crypto.randomUUID(), dataSourceId, type: 'checkbox', name: 'Filed?', position: 'z5', config: {} },
    }],
  });
  await panel.evaluate(() => window.dispatchEvent(new Event('focus')));
  await panel.getByRole('checkbox', { name: 'Filed?' }).waitFor();
  await panel.waitForTimeout(400);
  await panel.screenshot({ path: 'e2e/shots/new-column.png' });
  step('a column added while the form was open showed up in it');
  await panel.getByRole('button', { name: 'Cancel' }).click();
  await undo();
  await settled(6);
  step('found a database by keyboard, saved a row, edited its details, and undid it');
  step('a database set to ask opened its details by itself');

  await openChooser();
  await panel.getByRole('button', { name: 'New page' }).click();
  await panel.getByLabel('Title of the new page').fill('Kept privately');
  await panel.getByRole('button', { name: 'Change where the new page goes' }).click();
  await panel.getByRole('radio', { name: /^Private/ }).check();
  await panel.getByRole('button', { name: 'Done' }).click();
  await panel.getByText('Only you can see it.').waitFor();
  await panel.screenshot({ path: 'e2e/shots/new-page.png' });
  await panel.getByRole('button', { name: 'Create', exact: true }).click();
  const fresh = await until('new page', async () => {
    const place = await stored('place');
    return place.title === 'Kept privately' && place;
  });
  await press();
  tiles = await settled(7);
  assert.equal(tiles[0].place.pageId, fresh.pageId);
  assert.match((await (await api(`/pages/${fresh.pageId}/markdown`)).json()).content, /widely/);
  const kept = async () => (await (await api(`/pages/${fresh.pageId}/markdown`)).json()).content;
  await panel.getByRole('button', { name: 'Title' }).click();
  await panel.getByRole('textbox', { name: 'Title for this clip' }).fill('Seaweed prints');
  await panel.screenshot({ path: 'e2e/shots/title.png' });
  await panel.getByRole('button', { name: 'Add title' }).click();
  await until('title', async () => (await stored('tiles'))[0].title === 'Seaweed prints');
  assert.match(await kept(), /### Seaweed prints\s+It is/);
  step('made a private page, saved to it, and put a title above the clip');

  const child = await api('/pages', {
    method: 'POST',
    body: JSON.stringify({
      requestId: crypto.randomUUID(), workspaceId, parentId: pageId, title: `Prints ${title}`,
    }),
  });
  assert.equal(child.status, 201);
  await openChooser();
  await panel.getByText(`${title} > Prints ${title}`).waitFor();
  await panel.waitForTimeout(400);
  await panel.screenshot({ path: 'e2e/shots/paths.png' });
  await panel.keyboard.press('Escape');
  step('a page inside a page shows its path');

  const plates = await context.newPage();
  await plates.goto('http://127.0.0.1:8094/gallery');
  await plates.waitForLoadState('load');
  const saveImage = (selector, count) => plates.evaluate((s) => document.querySelector(s).src, selector).then(async (srcUrl) => {
    await plates.bringToFront();
    await worker.evaluate(async (src) => {
      const [tab] = await chrome.tabs.query({ url: 'http://127.0.0.1:8094/gallery' });
      chrome.contextMenus.onClicked.dispatch({ menuItemId: 'save-picture', srcUrl: src, frameId: 0 }, tab);
    }, srcUrl);
    return count && settled(count);
  });
  const imagesOn = async (pageId) =>
    (await (await api(`/pages/${pageId}/content-graph?limit=1000`)).json()).items
      .filter((item) => item.kind === 'block' && item.value.type === 'image')
      .map((item) => item.value.content);
  const fileOf = async ({ fileId }) => Buffer.from(await (await api(`/files/${fileId}`)).arrayBuffer());

  let tileCount = (await stored('tiles')).length;
  tiles = await saveImage('#own', ++tileCount);
  assert.equal(tiles[0].status, 'saved', tiles[0].problem);
  assert.equal(tiles[0].picture, 'original');
  assert.equal(tiles[0].text, 'The Ten Largest, No. 5');
  let images = await imagesOn(fresh.pageId);
  assert.equal(images.length, 1);
  assert.equal(images[0].altText, 'The Ten Largest, No. 5');
  assert.ok((await fileOf(images[0])).equals(picture), 'the file is not the original');
  await panel.bringToFront();
  await panel.waitForTimeout(700);
  await panel.screenshot({ path: 'e2e/shots/picture.png' });
  step('right-click saved the original picture, on a page with a strict policy');

  await undo();
  await settled(--tileCount);
  assert.equal((await imagesOn(fresh.pageId)).length, 0);
  step('Undo took the picture out');

  tiles = await saveImage('#closed', ++tileCount);
  assert.equal(tiles[0].status, 'saved', tiles[0].problem);
  assert.equal(tiles[0].picture, 'screen');
  images = await imagesOn(fresh.pageId);
  const shot = await fileOf(images[0]);
  assert.equal(shot.subarray(1, 4).toString(), 'PNG');
  assert.equal(shot.readUInt32BE(16), 300 * (await plates.evaluate(() => devicePixelRatio)));
  await panel.bringToFront();
  await panel.waitForTimeout(700);
  await panel.screenshot({ path: 'e2e/shots/picture-screen.png' });
  step('a picture its site does not share was cropped from the screen');

  await panel.evaluate(async (base64) => {
    const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
    const data = new DataTransfer();
    data.items.add(new File([bytes], 'plate.jpg', { type: 'image/jpeg' }));
    data.setData('text/html', '<img src="https://plates.example/plate.jpg" alt="Dragged plate">');
    for (const type of ['dragenter', 'dragover', 'drop'])
      document.querySelector('.panel').dispatchEvent(new DragEvent(type, { dataTransfer: data, bubbles: true, cancelable: true }));
  }, picture.toString('base64'));
  tiles = await settled(++tileCount);
  assert.equal(tiles[0].status, 'saved', tiles[0].problem);
  assert.equal(tiles[0].text, 'Dragged plate');
  step('a dragged picture was saved');

  await panel.bringToFront();
  await panel.getByRole('button', { name: 'Details' }).click();
  await panel.getByLabel('Caption').fill('Plate five, seen in Stockholm');
  await panel.getByLabel('Alt text').fill('A large pink flower');
  await panel.waitForTimeout(500);
  await panel.screenshot({ path: 'e2e/shots/picture-form.png' });
  await panel.getByRole('button', { name: 'Save details' }).click();
  await until('the caption', async () => (await stored('tiles'))[0].pictureMark);
  images = await imagesOn(fresh.pageId);
  const described = images.find(({ altText }) => altText === 'A large pink flower');
  assert.equal(described?.caption[0].text, 'Plate five, seen in Stockholm');
  assert.ok((await fileOf(described)).equals(picture));
  await panel.waitForTimeout(500);
  await panel.screenshot({ path: 'e2e/shots/picture-described.png' });
  const onLeafen = images.length;
  await undo();
  await settled(--tileCount);
  assert.equal((await imagesOn(fresh.pageId)).length, onLeafen - 1);
  step('gave a picture a caption and alt text, then undid it');

  const reading = await context.newPage();
  await reading.goto('http://127.0.0.1:8094/article');
  await reading.waitForLoadState('load');
  const savePage = async () => {
    await reading.bringToFront();
    await worker.evaluate(async () => {
      const [tab] = await chrome.tabs.query({ url: 'http://127.0.0.1:8094/article' });
      chrome.contextMenus.onClicked.dispatch({ menuItemId: 'save-page', frameId: 0 }, tab);
    });
    const saved = await settled(++tileCount);
    assert.equal(saved[0].status, 'saved', saved[0].problem);
    return saved[0];
  };
  const stuck = await context.newPage();
  await stuck.goto('http://127.0.0.1:8094/stuck', { waitUntil: 'commit' });
  await stuck.locator('footer').waitFor();
  await worker.evaluate(async () => {
    const [tab] = await chrome.tabs.query({ url: 'http://127.0.0.1:8094/stuck' });
    chrome.commands.onCommand.dispatch('save-selection', tab);
  });
  const [unstuck] = await settled(++tileCount);
  assert.equal(unstuck.status, 'saved', unstuck.problem);
  assert.ok(unstuck.page.open);
  await stuck.close();
  await panel.bringToFront();
  await panel.getByRole('button', { name: 'Undo' }).click();
  await settled(--tileCount);
  step('the shortcut saved a page with a frame that never finishes loading');

  const pageOf = async (id) => (await (await api(`/pages/${id}`)).json());
  const wordsOn = async (id) => (await (await api(`/pages/${id}/markdown`)).json()).content;
  const checkArticle = (content) => {
    assert.match(content, /## Dates/);
    assert.match(content, /1843/);
    assert.match(content, /```javascript\s+const sun = 1;/);
    assert.match(content, /Picture: \[Behind a wall\]\(http:\/\/127\.0\.0\.1:8095\/klint\.jpg\)/);
    assert.match(content, /From \[The first photo book/);
    assert.doesNotMatch(content, /Hidden instructions|Cookies|Home/);
  };
  const whole = await savePage();
  assert.equal(whole.linked, 1);
  assert.equal(whole.picture, 'original');
  const own = await pageOf(whole.page.open);
  assert.equal(own.title, 'The first photo book was a book of seaweed');
  assert.equal(own.parentId, fresh.pageId);
  checkArticle(await wordsOn(whole.page.open));
  images = await imagesOn(whole.page.open);
  assert.deepEqual(images.map(({ altText }) => altText), ['A plate', 'In no figure']);
  assert.equal(images[0].caption[0].text, 'Plate one');
  assert.ok((await fileOf(images[0])).equals(picture));
  const blocksOf = async (id) => (await (await api(`/pages/${id}/content-graph?limit=1000`)).json()).items.filter(({ kind }) => kind === 'block').map(({ value }) => value);
  const inPage = await blocksOf(whole.page.open);
  const table = inPage.find(({ type }) => type === 'table');
  assert.equal(table.content.hasColumnHeader, true);
  assert.equal(inPage.filter(({ parentId }) => parentId === table.id).length, 3);
  await panel.bringToFront();
  await panel.waitForTimeout(700);
  await panel.screenshot({ path: 'e2e/shots/page.png' });
  step('saved a whole article as its own page, with both pictures, its table and code');

  await panel.getByRole('button', { name: 'Title' }).click();
  await panel.getByRole('textbox', { name: 'Title of the page' }).fill('Seaweed, printed by the sun');
  await panel.getByRole('button', { name: 'Save title' }).click();
  await until('the new title', async () => (await pageOf(whole.page.open)).title === 'Seaweed, printed by the sun');
  await undo();
  await settled(--tileCount);
  assert.equal((await pageOf(whole.page.open)).inTrash, true);
  step('renamed that page, and Undo put it in the Trash');

  await panel.getByRole('button', { name: 'Add to the end instead' }).click();
  await until('the choice', async () => (await stored('pagesGo')) === 'end');
  const beforeEnd = (await blocksOf(fresh.pageId)).length;
  const atEnd = await savePage();
  assert.equal(atEnd.page.open, undefined);
  const onPage = await wordsOn(fresh.pageId);
  assert.match(onPage, /# The first photo book was a book of seaweed/);
  checkArticle(onPage.slice(onPage.indexOf('# The first photo book')));
  await panel.bringToFront();
  await panel.waitForTimeout(700);
  await panel.screenshot({ path: 'e2e/shots/page-end.png' });
  await undo();
  await settled(--tileCount);
  assert.equal((await blocksOf(fresh.pageId)).length, beforeEnd);
  step('added the article to the end of the page instead, and undid exactly that');

  const older = await savePage();
  const newer = await savePage();
  const both = (await blocksOf(fresh.pageId)).length;
  await panel.bringToFront();
  const openOlder = (id) => panel.locator(`[data-tile="${id}"]`).click();
  await openOlder(older.id);
  await panel.getByRole('button', { name: 'Remove' }).click();
  await panel.getByRole('button', { name: 'Keep it' }).click();
  assert.equal((await blocksOf(fresh.pageId)).length, both);
  await panel.getByRole('button', { name: 'Remove' }).click();
  await panel.waitForTimeout(500);
  await panel.screenshot({ path: 'e2e/shots/older-remove.png' });
  await panel.getByRole('button', { name: 'Remove' }).click();
  const [remaining] = await settled(--tileCount);
  assert.equal(remaining.id, newer.id);
  assert.equal((await blocksOf(fresh.pageId)).length - beforeEnd, (both - beforeEnd) / 2);
  step('removed an older clip from the page after a second yes, and left the newer one');

  await openChooser();
  await panel.getByRole('combobox').fill(shelfTitle);
  await panel.getByRole('option', { name: shelfTitle, selected: true }).waitFor();
  await panel.keyboard.press('Enter');
  await until('database chosen', async () => (await stored('place')).kind === 'database');
  const olderRow = await savePage();
  const [filed] = await until('row', async () => ((await rows()).length ? rows() : null));
  assert.match(JSON.stringify(filed.value.values), /The first photo book was a book of seaweed/);
  checkArticle(await wordsOn(filed.value.id));
  assert.equal((await imagesOn(filed.value.id)).length, 2);
  step('saved the article as a row of a database, with its pictures');

  await savePage();
  await until('two rows', async () => (await rows()).length === 2);
  await panel.bringToFront();
  await openOlder(olderRow.id);
  await panel.getByRole('button', { name: 'Details' }).click();
  await panel.getByRole('textbox', { name: 'Title', exact: true }).fill('Seaweed, filed last week');
  await panel.getByRole('button', { name: 'Save details' }).click();
  await until('the new title', async () => JSON.stringify(await rows()).includes('Seaweed, filed last week'));
  await panel.getByRole('button', { name: 'Remove' }).click();
  await panel.getByRole('button', { name: 'Remove' }).click();
  await settled(--tileCount);
  assert.equal((await rows()).length, 1);
  assert.doesNotMatch(JSON.stringify(await rows()), /filed last week/);
  step('edited an older row, then moved it to the Trash');

  // As if the person had opened the panel again.
  const lookAgain = async () => {
    await panel.reload();
    await panel.bringToFront();
  };
  const setTrash = async (pageId, inTrash) => {
    const { cursor } = await pageOf(pageId);
    const told = await api(`/pages/${pageId}/metadata`, {
      method: 'PATCH',
      body: JSON.stringify({ mutationId: crypto.randomUUID(), baseCursor: cursor, inTrash }),
    });
    assert.equal(told.status, 200);
  };
  const missing = async (tileId) => (await stored('tiles')).find((each) => each.id === tileId).missing;
  await worker.evaluate((next) => chrome.storage.local.set({ place: next, pagesGo: 'own' }), fresh);
  const watched = await savePage();
  await setTrash(watched.page.open, true);
  await lookAgain();
  await until('in the Trash', async () => (await missing(watched.id)) === 'trash');
  await panel.getByText(/in Leafen's Trash/i).first().waitFor();
  await setTrash(watched.page.open, false);
  await lookAgain();
  await until('restored', async () => (await missing(watched.id)) === undefined);
  step('noticed a page put in the Trash in Leafen, and its return');

  await setTrash(fresh.pageId, true);
  await lookAgain();
  await panel.getByText(`${fresh.title} is in Leafen's Trash.`).waitFor();
  await until('the page inside it too', async () => (await missing(watched.id)) === 'trash');
  assert.equal(await missing(newer.id), 'trash');
  await setTrash(fresh.pageId, false);
  await lookAgain();
  await until('all restored', async () => !(await missing(watched.id)) && !(await missing(newer.id)));
  await until('the place too', async () => !(await stored('placeMissing')));
  step('said that the chosen page itself was in the Trash');

  const toCut = await (await api(`/pages/${fresh.pageId}/content-graph?limit=1000`)).json();
  const cutIds = toCut.items.filter(({ kind, value }) => kind === 'block' && !value.parentId && value.type !== 'child_page').map(({ value }) => value.id);
  const cut = await api(`/pages/${fresh.pageId}/content-graph/mutations`, {
    method: 'POST',
    body: JSON.stringify({
      mutationId: crypto.randomUUID(),
      baseGraphRevision: toCut.snapshotRevision,
      operations: cutIds.map((blockId) => ({ kind: 'deleteBlock', deletion: { blockId } })),
    }),
  });
  assert.ok(cut.ok, await cut.clone().text());
  await lookAgain();
  await until('deleted from the page', async () => (await missing(newer.id)) === 'gone');
  assert.equal(await missing(watched.id), undefined);
  await openOlder(newer.id);
  await panel.getByRole('button', { name: 'Clear from shelf' }).click();
  await until('cleared', async () => !(await stored('tiles')).some((each) => each.id === newer.id));
  step('noticed a clip deleted from its page in Leafen, and cleared it from the shelf');

  const kept0 = await worker.evaluate(async () => {
    const db = await new Promise((r) => { const q = indexedDB.open('pictures'); q.onsuccess = () => r(q.result); });
    return new Promise((r) => { const q = db.transaction('previews').objectStore('previews').count(); q.onsuccess = () => r(q.result); });
  });
  assert.ok(kept0 >= 2);

  const last = (await stored('connection')).accessToken;
  await setup.bringToFront();
  await setup.getByRole('button', { name: 'Disconnect' }).click();
  await until('wiped', async () => Object.keys(await worker.evaluate(() => chrome.storage.local.get())).length === 0);
  const left = await worker.evaluate(async () => {
    const db = await new Promise((r) => { const q = indexedDB.open('pictures'); q.onsuccess = () => r(q.result); });
    const count = (name) => new Promise((r) => { const q = db.transaction(name).objectStore(name).count(); q.onsuccess = () => r(q.result); });
    return (await count('originals')) + (await count('previews'));
  });
  assert.equal(left, 0);
  const after = await fetch(`${LEAFEN}/api/leafen/v1/account/profile`, { headers: { authorization: `Bearer ${last}` } });
  assert.equal(after.status, 401);
  step('disconnecting wiped the extension and killed the key');
  // This build has the host built in, so Chrome will not let Disconnect give it back.
  const expected = /ERR_CONNECTION_REFUSED|cannot remove required permissions/;
  assert.deepEqual(failures.filter((f) => !expected.test(f)), []);
} finally {
  // Leafen allows an account 25 logins, so each run has to give its own back.
  if (session) {
    const { sessionId } = JSON.parse(Buffer.from(session.split('.')[1], 'base64url'));
    const ended = await fetch(`${LEAFEN}/api/leafen/v1/account/sessions/${sessionId}`, {
      method: 'DELETE',
      headers: { authorization: session },
    });
    if (!ended.ok) process.stderr.write(`Could not log the test out of Leafen: ${ended.status}\n`);
  }
  await context.close();
  site.close();
  wall.close();
  rmSync(profile, { recursive: true, force: true });
}
