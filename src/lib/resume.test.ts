import 'fake-indexeddb/auto';
import { beforeEach, expect, it, vi } from 'vitest';
import { browser } from 'wxt/browser';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import { findServer } from './leafen/auth';
import { resume, watchWaiting } from './resume';
import * as shelf from './shelf';
import type { Account, Tile } from './view';

vi.mock('./leafen/auth', () => ({ findServer: vi.fn() }));

const account = (reach: Account['reach']): Account => ({ origin: 'http://nas:8090', reach, personId: 'p', personName: 'Mina', workspaces: [] });
const place = { workspaceId: 'w', workspaceName: 'W', pageId: 'p', title: 'P' };
const tile = (id: string, more: Partial<Tile> = {}): Tile => ({ id, place, text: id, source: null, savedAt: 1, status: 'failed', waiting: true, ...more });
const set = (reach: Account['reach'], tiles: Tile[]) => browser.storage.local.set({ account: account(reach), tiles });
const saved: string[] = [];
const works = async (id: string) => {
  saved.push(id);
  await shelf.restartTile(id);
  await shelf.settleTile(id, { blocks: 1 });
};

beforeEach(() => {
  fakeBrowser.reset();
  saved.length = 0;
  vi.mocked(findServer).mockReset().mockImplementation(async ([server]) => server ?? null);
});

it('saves what waits, oldest first, and leaves other failures to the person', async () => {
  await set('encrypted', [tile('new'), tile('refused', { waiting: undefined }), tile('old')]);
  await Promise.all([resume(works), resume(works)]);
  expect(saved).toEqual(['old', 'new']);
});

it('sends nothing while the server is away, and stops when it goes away again', async () => {
  await set('encrypted', [tile('new'), tile('old')]);
  vi.mocked(findServer).mockResolvedValueOnce(null);
  await resume(works);
  expect(saved).toEqual([]);
  await resume(async (id) => void saved.push(id));
  expect(saved).toEqual(['old']);
});

it('looks by itself only while something waits, and never over a network without encryption', async () => {
  const looking = async () => (await browser.alarms.get('resume')) !== undefined;
  for (const [reach, expected] of [['encrypted', true], ['this-computer', true], ['tailscale', false], ['local-network', false]] as const) {
    await set(reach, [tile('a')]);
    await watchWaiting();
    expect([reach, await looking()]).toEqual([reach, expected]);
  }
  await set('encrypted', [tile('a')]);
  await watchWaiting();
  await resume(works);
  expect(await looking()).toBe(false);
});
