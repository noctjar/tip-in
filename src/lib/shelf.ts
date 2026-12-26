import { browser } from 'wxt/browser';
import type { Clip } from './clip';
import { clearPictures, prunePictures } from './pictures';
import { type Connection, readConnection } from './vault';
import type { Account, Home, Missing, Place, Tile, View } from './view';

const MAX_TILES = 60;
const MAX_RECENTS = 8;
const clipKey = (id: string) => `clip:${id}`;

async function get<T>(key: string): Promise<T | null> {
  return ((await browser.storage.local.get(key))[key] as T | undefined) ?? null;
}

// Saves can overlap, and each change to the tiles is a read then a write.
let turn: Promise<unknown> = Promise.resolve();
function inTurn<T>(work: () => Promise<T>): Promise<T> {
  const result = turn.then(work, work);
  turn = result.catch(() => undefined);
  return result;
}

export const readAccount = () => get<Account>('account');
export const readPlace = () => get<Place>('place');
export const readClip = (id: string) => get<Clip>(clipKey(id));
export const readTiles = async () => (await get<Tile[]>('tiles')) ?? [];
export const readTile = async (id: string) => (await readTiles()).find((tile) => tile.id === id) ?? null;

/** Leafen only lists pages the person edited last, so we keep our own list too. */
export const readRecents = async () => (await get<Place[]>('recents')) ?? [];

export function writePlace(place: Place): Promise<void> {
  return inTurn(async () => {
    const others = (await readRecents()).filter((recent) => recent.pageId !== place.pageId);
    await browser.storage.local.set({ place, recents: [place, ...others].slice(0, MAX_RECENTS) });
  });
}

export const readPagesGo = async () => (await get<View['pagesGo']>('pagesGo')) ?? 'own';
export const writePagesGo = (pagesGo: View['pagesGo']) => browser.storage.local.set({ pagesGo });

export const readHome = () => get<Home>('home');
export const writeHome = (home: Home) => browser.storage.local.set({ home });

const HOLD_FOR = 10 * 60_000;

/** A clip caught before a place was chosen. Only the latest one waits. */
export const holdClip = (clip: Clip) =>
  browser.storage.local.set({ waiting: { clip, at: Date.now() } });

/** Null once it is old: by then it could land on a page it was never meant for. */
export async function takeHeldClip(): Promise<Clip | null> {
  const held = await get<{ clip: Clip; at: number }>('waiting');
  await browser.storage.local.remove('waiting');
  return held && Date.now() - held.at < HOLD_FOR ? held.clip : null;
}

/** One line for the side panel, for things that belong to no tile. */
export const notify = (text: string) =>
  browser.storage.local.set({ notice: { text, at: Date.now() } });

/**
 * Clips saved for one server mean nothing to another, so they do not carry over.
 * The key and account change in one write, so they can never name two servers.
 */
export function openAccount(
  account: Account,
  connection: Connection,
  loose: Connection | null,
): Promise<void> {
  return inTurn(async () => {
    // Two people can share one browser and one server.
    const owner = `${account.origin} ${account.personId}`;
    if ((await get<string>('shelfOwner')) !== owner) await clearShelf();
    await browser.storage.local.set({ account, connection, loose, shelfOwner: owner });
  });
}

/**
 * Signs out once the server ended the connection the work began with, unless the person connected again meanwhile.
 * Keeps the tiles, so nothing is lost until then.
 */
export function closeAccount(ended: Connection | null): Promise<void> {
  return inTurn(async () => {
    const now = await readConnection();
    // A renewed key keeps its clientId, and every sign-in gets a new one.
    if (now && (now.origin !== ended?.origin || now.clientId !== ended.clientId)) return;
    await browser.storage.local.remove(['connection', 'account', 'waiting']);
  });
}

export const forgetEverything = () =>
  inTurn(async () => {
    await browser.storage.local.clear();
    await clearPictures();
  });

export async function dropUnusedPictures(): Promise<void> {
  const stored = await browser.storage.local.get<Record<string, unknown>>();
  const waiting = (stored.waiting as { clip: Clip } | undefined)?.clip;
  const clips = Object.keys(stored).filter((key) => key.startsWith('clip:')).map((key) => stored[key] as Clip);
  const blocks = [...clips, ...(waiting ? [waiting] : [])].flatMap((clip) => clip.blocks);
  await prunePictures(
    new Set(blocks.flatMap((block) => (block.type === 'image' ? [block.picture] : []))),
    new Set(((stored.tiles as Tile[] | undefined) ?? []).map(({ id }) => id)),
  );
}

async function clearShelf(): Promise<void> {
  const all = Object.keys(await browser.storage.local.get());
  await browser.storage.local.remove([
    'place',
    'recents',
    'asking',
    'home',
    'tiles',
    'waiting',
    'notice',
    'placeMissing',
    ...all.filter((key) => key.startsWith('clip:')),
  ]);
  await clearPictures();
}

/**
 * Stores the clip and its tile together, before any request is made.
 * False when somebody else connected since the save began: the clip is not theirs to see or send.
 */
export function addTile(tile: Tile, clip: Clip, { origin, personId }: Account): Promise<boolean> {
  return inTurn(async () => {
    const now = await readAccount();
    if (now?.origin !== origin || now.personId !== personId) return false;
    const tiles = [tile, ...((await get<Tile[]>('tiles')) ?? [])];
    // Only finished saves may fall off the end.
    const kept = tiles.filter((t, i) => i < MAX_TILES || t.status !== 'saved');
    await browser.storage.local.set({ [clipKey(tile.id)]: clip, tiles: kept });
    return true;
  });
}

/** False when the tile is gone, as after disconnecting, so nothing more may be stored or sent for it. */
export function replaceClip(id: string, clip: Clip): Promise<boolean> {
  return inTurn(async () => {
    const tiles = (await get<Tile[]>('tiles')) ?? [];
    if (!tiles.some((tile) => tile.id === id && tile.status === 'saving')) return false;
    await browser.storage.local.set({ [clipKey(id)]: clip });
    return true;
  });
}

type Changeable = 'title' | 'facts' | 'text' | 'picture' | 'pictureMark' | 'progress' | 'linked';

/** Changes a tile that is still on the shelf. */
export function describeTile(id: string, change: Partial<Pick<Tile, Changeable>>): Promise<void> {
  return inTurn(async () => {
    const tiles = ((await get<Tile[]>('tiles')) ?? []).map((tile) =>
      tile.id === id ? { ...tile, ...change } : tile,
    );
    await browser.storage.local.set({ tiles });
  });
}

export function setAsking(pageId: string, asking: boolean): Promise<void> {
  return inTurn(async () => {
    const others = ((await get<string[]>('asking')) ?? []).filter((id) => id !== pageId);
    await browser.storage.local.set({ asking: asking ? [...others, pageId] : others });
  });
}

/** Notes what a check found. Anything the check could not tell is left as it was. */
export function noteStanding(found: Map<string, Missing | 'here'>, place?: View['placeMissing']): Promise<void> {
  return inTurn(async () => {
    const tiles = (await get<Tile[]>('tiles')) ?? [];
    const next = tiles.map((tile) => {
      const now = found.get(tile.id);
      if (!now || tile.status !== 'saved' || now === (tile.missing ?? 'here')) return tile;
      const { missing: _, ...rest } = tile;
      return now === 'here' ? rest : { ...rest, missing: now };
    });
    // Each write redraws the panel.
    if (next.some((tile, index) => tile !== tiles[index])) await browser.storage.local.set({ tiles: next });
    if (place !== undefined) await browser.storage.local.set({ placeMissing: place });
  });
}

/** Only for a clip that is not in Leafen as far as we know. */
export function discardTile(id: string): Promise<boolean> {
  return inTurn(async () => {
    const tiles = (await get<Tile[]>('tiles')) ?? [];
    const tile = tiles.find((each) => each.id === id);
    if (tile?.status !== 'failed' && !tile?.missing) return false;
    await browser.storage.local.set({ tiles: tiles.filter((each) => each !== tile) });
    await browser.storage.local.remove(clipKey(id));
    return true;
  });
}

export function removeTile(id: string): Promise<void> {
  return inTurn(async () => {
    const tiles = ((await get<Tile[]>('tiles')) ?? []).filter((tile) => tile.id !== id);
    await browser.storage.local.set({ tiles });
  });
}

export function settleTile(
  id: string,
  outcome: { blocks: number } | { problem: string; waiting?: true },
): Promise<void> {
  const failed = 'problem' in outcome;
  return inTurn(async () => {
    const tiles = ((await get<Tile[]>('tiles')) ?? []).map((tile): Tile => {
      if (tile.id !== id) return tile;
      const { problem: _, progress: __, waiting: ___, ...rest } = tile;
      return { ...rest, ...outcome, status: failed ? 'failed' : 'saved' };
    });
    await browser.storage.local.set({ tiles });
    if (!failed) await browser.storage.local.remove(clipKey(id));
  });
}

/** False when it is already being saved, so two presses make one attempt. */
export function restartTile(id: string): Promise<boolean> {
  return inTurn(async () => {
    const tiles = (await get<Tile[]>('tiles')) ?? [];
    if (tiles.find((tile) => tile.id === id)?.status !== 'failed') return false;
    await browser.storage.local.set({
      tiles: tiles.map((t) => (t.id === id ? { ...t, status: 'saving' as const, waiting: undefined } : t)),
    });
    return true;
  });
}

/** Chrome can stop the worker mid-save. A fresh worker has nothing in flight. */
export function markInterrupted(): Promise<void> {
  return inTurn(async () => {
    const tiles = (await get<Tile[]>('tiles')) ?? [];
    if (!tiles.some((tile) => tile.status === 'saving')) return;
    await browser.storage.local.set({
      tiles: tiles.map((tile) =>
        tile.status === 'saving'
          ? { ...tile, progress: undefined, status: 'failed' as const, problem: 'Saving was interrupted. Try again.' }
          : tile,
      ),
    });
  });
}
