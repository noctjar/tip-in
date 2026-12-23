import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { browser } from 'wxt/browser';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import { connect, endLoose } from './connecting';
import { endConnection, signIn, useKey } from './leafen/auth';
import { createClient } from './leafen/client';
import { Problem } from './problem';
import * as shelf from './shelf';
import { type Connection, readConnection, readLoose, writeLoose } from './vault';

vi.mock('./leafen/auth', () => ({ signIn: vi.fn(), endConnection: vi.fn(), useKey: vi.fn() }));
vi.mock('./leafen/client', () => ({ createClient: vi.fn() }));

const key = (origin: string, clientId: string): Connection => ({
  origin, issuer: origin, clientId, accessToken: `a-${clientId}`, refreshToken: 'r', expiresAt: 1,
});
const fresh = key('https://new.example', 'new');
const old = key('https://old.example', 'old');
const account = (origin: string) => ({
  origin, reach: 'encrypted' as const, personId: 'p', personName: 'Mina', workspaces: [],
});
const NEW = 'https://new.example/*';
const OLD = 'https://old.example/*';
let granted: string[];

const answers = (workspaces: () => Promise<{ id: string; name: string }[]>) =>
  vi.mocked(createClient).mockReturnValue({
    profile: async () => ({ name: 'Mina' }),
    workspaces,
  } as ReturnType<typeof createClient>);
const refuses = () => answers(() => Promise.reject(new Problem('Connect again.', true)));

beforeEach(() => {
  fakeBrowser.reset();
  vi.clearAllMocks();
  granted = [NEW];
  vi.mocked(signIn).mockResolvedValue(fresh);
  vi.mocked(endConnection).mockResolvedValue(true);
  answers(async () => [{ id: 'w', name: 'W' }]);
  Object.assign(browser.permissions, {
    contains: async () => true,
    getAll: async () => ({ origins: granted }),
    remove: async ({ origins }: { origins: string[] }) => {
      granted = granted.filter((host) => !origins.includes(host));
      return true;
    },
  });
});

describe('connect', () => {
  it('leaves nothing behind when the new server refuses', async () => {
    refuses();
    await expect(connect(fresh.origin)).rejects.toThrow('Connect again.');
    expect(endConnection).toHaveBeenCalledWith(fresh);
    expect([await readConnection(), await readLoose(), await shelf.readAccount()]).toEqual([null, null, null]);
    expect(granted).toEqual([]);
  });

  it('keeps the connection in use when a new server refuses', async () => {
    await shelf.openAccount(account(old.origin), old, null);
    granted = [NEW, OLD];
    refuses();
    const problem = await connect(fresh.origin).catch((error: unknown) => error);
    // Otherwise the worker would sign the person out of the old server.
    expect(problem).toMatchObject({ signedOut: false });
    expect(await readConnection()).toEqual(old);
    expect((await shelf.readAccount())?.origin).toBe(old.origin);
    expect(granted).toEqual([OLD]);
  });

  it('says so when a failed connect could not be ended on the server', async () => {
    refuses();
    vi.mocked(endConnection).mockResolvedValue(false);
    await expect(connect(fresh.origin)).rejects.toThrow('Remove Tip-In there');
  });

  it('stores the key and account together, never one server under the other', async () => {
    await shelf.openAccount(account(old.origin), old, null);
    const pairs: unknown[] = [];
    answers(async () => {
      pairs.push([(await readConnection())?.origin, (await shelf.readAccount())?.origin]);
      return [];
    });
    vi.mocked(endConnection).mockImplementation(async () => {
      pairs.push([(await readConnection())?.origin, (await shelf.readAccount())?.origin, (await readLoose())?.origin]);
      return true;
    });
    await connect(fresh.origin);
    expect(pairs).toEqual([
      [old.origin, old.origin],
      [fresh.origin, fresh.origin, old.origin],
    ]);
  });

  it('reports an old key it could not end, and gives back the old host', async () => {
    await shelf.openAccount(account(old.origin), old, null);
    granted = [NEW, OLD];
    vi.mocked(endConnection).mockResolvedValue(false);
    expect(await connect(fresh.origin)).toEqual({ oldEndedOnServer: false });
    expect(granted).toEqual([NEW]);
  });

  it('gives back a host left behind while signed out, or by a cancelled sign-in', async () => {
    granted = [NEW, OLD];
    await connect(fresh.origin);
    expect(granted).toEqual([NEW]);
    granted = [NEW, OLD];
    vi.mocked(signIn).mockRejectedValue(new Problem('Nothing was connected.'));
    await expect(connect(old.origin)).rejects.toThrow('Nothing was connected.');
    expect(granted).toEqual([NEW]);
  });

  it('takes a pasted key without signing in, and does not end it when the try fails', async () => {
    const pasted: Connection = { ...key(fresh.origin, 'pasted:1'), refreshToken: '', pasted: true };
    vi.mocked(useKey).mockResolvedValue(pasted);
    refuses();
    await expect(connect(fresh.origin, 'lmc_x')).rejects.toMatchObject({ signedOut: false });
    expect([await readConnection(), await readLoose()]).toEqual([null, null]);
    answers(async () => []);
    await connect(fresh.origin, 'lmc_x');
    expect(await readConnection()).toEqual(pasted);
    vi.mocked(useKey).mockResolvedValue({ ...pasted, clientId: 'pasted:2' });
    await connect(fresh.origin, 'lmc_x');
    expect([(await readConnection())?.clientId, await readLoose()]).toEqual(['pasted:2', null]);
    expect(signIn).not.toHaveBeenCalled();
    expect(endConnection).not.toHaveBeenCalled();
  });

  it('refuses a second connect while one is open, then allows another', async () => {
    const first = connect(fresh.origin);
    await expect(connect(fresh.origin)).rejects.toThrow('already connecting');
    await first;
    expect(signIn).toHaveBeenCalledTimes(1);
    await connect(fresh.origin);
  });
});

it('ends a key left by a stopped worker, but keeps it while the server is away', async () => {
  await writeLoose(old);
  vi.mocked(endConnection).mockResolvedValueOnce(false);
  await endLoose();
  expect(await readLoose()).toEqual(old);
  await endLoose();
  expect(await readLoose()).toBeNull();
});
