import { browser } from 'wxt/browser';
import { findServer } from './leafen/auth';
import * as shelf from './shelf';
import type { Account } from './view';

const ALARM = 'resume';

/** Over http that leaves this computer, the key only goes out for something the person just did. */
export const sendsUnasked = (account: Account | null) =>
  account?.reach === 'encrypted' || account?.reach === 'this-computer';

const waiting = async () => (await shelf.readTiles()).filter((tile) => tile.waiting);

/** Looks every minute while a clip waits, and not at all otherwise. */
export async function watchWaiting(): Promise<void> {
  if (sendsUnasked(await shelf.readAccount()) && (await waiting()).length > 0) {
    // Making it again would push the next look back.
    if (!(await browser.alarms.get(ALARM))) await browser.alarms.create(ALARM, { periodInMinutes: 1 });
  } else {
    await browser.alarms.clear(ALARM);
  }
}

let resuming: Promise<void> | null = null;

/** Saves the clips that wait for Leafen, oldest first, once it answers. The first look carries no key. */
export function resume(retry: (id: string) => Promise<void>): Promise<void> {
  resuming ??= saveWaiting(retry).finally(() => {
    resuming = null;
  });
  return resuming;
}

async function saveWaiting(retry: (id: string) => Promise<void>): Promise<void> {
  const account = await shelf.readAccount();
  const tiles = await waiting();
  if (!account || tiles.length === 0 || !(await findServer([account]))) return;
  for (const { id } of tiles.toReversed()) {
    // Discarded or already retried by the person meanwhile.
    if (!(await shelf.readTile(id))?.waiting) continue;
    await retry(id);
    if ((await shelf.readTile(id))?.waiting) return;
  }
  await watchWaiting();
}
