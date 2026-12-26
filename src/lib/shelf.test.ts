import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { browser } from 'wxt/browser';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import type { Clip } from './clip';
import * as shelf from './shelf';
import { type Connection, readConnection } from './vault';
import type { Account, Tile } from './view';

const clip: Clip = { blocks: [{ type: 'paragraph', spans: [{ text: 'hello' }] }], source: null };
const place = { workspaceId: 'w', workspaceName: 'W', pageId: 'p', title: 'P' };
const tile = (id: string, status: Tile['status'] = 'saving'): Tile => ({
  id, place, text: 'hello', source: null, savedAt: 1, status,
});
const account = (origin: string, personId: string): Account => ({
  origin, reach: 'encrypted', personId, personName: 'Mina', workspaces: [],
});
const connection = (origin: string, clientId = 'c'): Connection => ({
  origin, issuer: origin, clientId, accessToken: 'a', refreshToken: 'r', expiresAt: 1,
});
const open = (origin: string, personId = 'mina', clientId = 'c') =>
  shelf.openAccount(
    account(origin, personId),
    connection(origin, clientId),
    null,
  );
const mina = account('https://a.test', 'mina');
const tiles = async () => (await browser.storage.local.get('tiles')).tiles as Tile[];

beforeEach(async () => {
  fakeBrowser.reset();
  await open('https://a.test');
});

describe('shelf', () => {
  it('keeps the shelf for the same person and clears it for another', async () => {
    await open('https://a.test');
    await shelf.addTile(tile('a'), clip, mina);
    await shelf.closeAccount(connection('https://a.test'));
    await open('https://a.test');
    expect(await tiles()).toHaveLength(1);
    await open('https://a.test', 'noor');
    expect(await tiles()).toBeUndefined();
    expect(await shelf.readClip('a')).toBeNull();
  });

  it('signs out when its connection ended, also after a renewal', async () => {
    await shelf.closeAccount({ ...connection('https://a.test'), accessToken: 'older', refreshToken: 'older' });
    expect(await readConnection()).toBeNull();
    expect(await shelf.readAccount()).toBeNull();
  });

  it('keeps a connection made while the old one was found to have ended', async () => {
    const old = connection('https://a.test');
    // Not awaited: the sign-out comes in while the new connection is being stored.
    const opening = open('https://a.test', 'mina', 'new');
    await Promise.all([opening, shelf.closeAccount(old)]);
    expect(await readConnection()).toMatchObject({ clientId: 'new' });
    expect(await shelf.readAccount()).toEqual(mina);
    await shelf.closeAccount(null);
    expect(await readConnection()).toMatchObject({ clientId: 'new' });
  });

  it('puts nothing on the shelf of somebody who connected meanwhile', async () => {
    await open('https://a.test', 'noor');
    expect(await shelf.addTile(tile('a'), clip, mina)).toBe(false);
    await open('https://b.test');
    expect(await shelf.addTile(tile('a'), clip, mina)).toBe(false);
    expect(await tiles()).toBeUndefined();
    expect(await shelf.readClip('a')).toBeNull();
  });

  it('keeps every tile when saves overlap', async () => {
    await Promise.all(['a', 'b', 'c'].map((id) => shelf.addTile(tile(id), clip, mina)));
    expect((await tiles()).map((t) => t.id).sort()).toEqual(['a', 'b', 'c']);
  });

  it('keeps the clip until the save is confirmed', async () => {
    await shelf.addTile(tile('a'), clip, mina);
    await shelf.settleTile('a', { problem: 'No connection.' });
    expect(await shelf.readClip('a')).toEqual(clip);
    expect((await tiles())[0]).toMatchObject({ status: 'failed', problem: 'No connection.' });

    expect(await shelf.restartTile('a')).toBe(true);
    expect(await shelf.restartTile('a')).toBe(false);
    await shelf.settleTile('a', { blocks: 2 });
    expect(await shelf.readClip('a')).toBeNull();
    expect((await tiles())[0]).not.toHaveProperty('problem');
  });

  it('describes one tile and remembers which databases ask', async () => {
    await shelf.addTile(tile('a'), clip, mina);
    await shelf.addTile(tile('b'), clip, mina);
    await shelf.describeTile('a', { title: 'Prints', facts: [] });
    expect((await tiles()).map((t) => t.title)).toEqual([undefined, 'Prints']);
    await shelf.setAsking('p', true);
    await shelf.setAsking('p', true);
    expect(await browser.storage.local.get('asking')).toEqual({ asking: ['p'] });
    await shelf.setAsking('p', false);
    expect(await browser.storage.local.get('asking')).toEqual({ asking: [] });
  });

  it('remembers recent pages once each, newest first', async () => {
    for (const pageId of ['a', 'b', 'a']) await shelf.writePlace({ ...place, pageId });
    expect((await shelf.readRecents()).map((p) => p.pageId)).toEqual(['a', 'b']);
  });

  it('hands over a waiting clip once, and not when it is old or after signing out', async () => {
    await shelf.holdClip(clip);
    expect(await shelf.takeHeldClip()).toEqual(clip);
    expect(await shelf.takeHeldClip()).toBeNull();

    await shelf.holdClip(clip);
    await shelf.closeAccount(connection('https://a.test'));
    expect(await shelf.takeHeldClip()).toBeNull();

    await shelf.holdClip(clip);
    vi.spyOn(Date, 'now').mockReturnValueOnce(Date.now() + 11 * 60_000);
    expect(await shelf.takeHeldClip()).toBeNull();
  });

  it('offers a retry for a save the worker did not live to finish', async () => {
    await shelf.addTile(tile('a'), clip, mina);
    await shelf.markInterrupted();
    expect((await tiles())[0]?.status).toBe('failed');
  });

  it('notes what is missing and what came back, and leaves the rest alone', async () => {
    for (const id of ['a', 'b', 'c']) await shelf.addTile(tile(id, 'saved'), clip, mina);
    await shelf.noteStanding(new Map([['a', 'trash'], ['b', 'gone']]), { pageId: 'p', how: 'trash' });
    expect((await tiles()).map(({ id, missing }) => [id, missing])).toEqual([['c', undefined], ['b', 'gone'], ['a', 'trash']]);
    await shelf.noteStanding(new Map([['a', 'here']]));
    expect((await tiles()).map(({ missing }) => missing)).toEqual([undefined, 'gone', undefined]);
    expect((await browser.storage.local.get('placeMissing')).placeMissing).toEqual({ pageId: 'p', how: 'trash' });
  });

  it('discards a failed or missing clip, and never one that is in Leafen or on its way', async () => {
    await shelf.addTile(tile('kept', 'saved'), clip, mina);
    await shelf.addTile(tile('going'), clip, mina);
    await shelf.addTile(tile('failed', 'failed'), clip, mina);
    expect(await shelf.discardTile('kept')).toBe(false);
    expect(await shelf.discardTile('going')).toBe(false);
    expect(await shelf.discardTile('failed')).toBe(true);
    expect(await shelf.readClip('failed')).toBeNull();
    expect((await tiles()).map(({ id }) => id)).toEqual(['going', 'kept']);
  });

  it('drops the shelf when a different server is connected, not the same one', async () => {
    await open('https://one.example');
    await shelf.addTile(tile('a', 'failed'), clip, account('https://one.example', 'mina'));
    await shelf.closeAccount(connection('https://a.test'));
    await open('https://one.example');
    expect(await tiles()).toHaveLength(1);

    await open('https://two.example');
    expect(await tiles()).toBeUndefined();
    expect(await shelf.readClip('a')).toBeNull();
  });
});
