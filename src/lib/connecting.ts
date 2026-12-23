import { browser } from 'wxt/browser';
import { endConnection, signIn, useKey } from './leafen/auth';
import { createClient } from './leafen/client';
import { readOriginal } from './pictures';
import { Problem } from './problem';
import { hostPermission, serverAddressCandidates } from './server-address';
import * as shelf from './shelf';
import { type Connection, readConnection, readLoose, writeLoose } from './vault';

let connecting = false;

/** Leaves either a working connection with its account, or what was there before. The key is one the person made. */
export async function connect(origin: string, key?: string): Promise<{ oldEndedOnServer: boolean }> {
  // Two at once would lose track of one of the new keys.
  if (connecting) throw new Problem('Tip-In is already connecting. Finish in the Leafen window first.');
  connecting = true;
  try {
    const [address] = serverAddressCandidates(origin);
    if (!address || address.origin !== origin) throw new Problem('That address is not valid. Copy it from Leafen and try again.');
    if (!(await browser.permissions.contains({ origins: [hostPermission(origin)] }))) {
      throw new Problem('Chrome has no access to that server. Press the button again and choose Allow.');
    }
    let fresh = key === undefined ? await signIn(origin) : await useKey(origin, key);
    // A pasted key is still in the person's hands, so a failed try does not end it.
    if (!fresh.pasted) await writeLoose(fresh);
    const leafen = createClient({
      read: async () => fresh,
      write: async (renewed) => {
        fresh = renewed;
        await writeLoose(fresh);
      },
      readPicture: readOriginal,
    });
    let old: Connection | null;
    try {
      const [person, workspaces] = await Promise.all([leafen.profile(), leafen.workspaces()]);
      old = await readConnection();
      // The same token pasted again is still in use, so it must not be ended as the old one.
      if (old?.accessToken === fresh.accessToken) old = null;
      await shelf.openAccount({ ...address, personId: person.id, personName: person.name, workspaces }, fresh, old);
    } catch (error) {
      throw await giveUp(fresh, error);
    }
    const oldEndedOnServer = old ? await endConnection(old) : true;
    await writeLoose(null);
    return { oldEndedOnServer };
  } finally {
    await keepOnlyNeededAccess();
    connecting = false;
  }
}

async function giveUp(fresh: Connection, error: unknown): Promise<unknown> {
  if (fresh.pasted) return error instanceof Problem ? new Problem(error.message) : error;
  const ended = await endConnection(fresh);
  await writeLoose(null);
  if (!(error instanceof Problem)) return error;
  // A new Problem, because "signed out" here is not about the connection in use.
  return new Problem(
    ended
      ? error.message
      : `${error.message} Leafen may still list this connection. Remove Tip-In there under Settings, Features, Agents.`,
  );
}

export async function disconnect(): Promise<{ endedOnServer: boolean }> {
  const connection = await readConnection();
  const endedOnServer = connection ? await endConnection(connection) : true;
  await shelf.forgetEverything();
  await keepOnlyNeededAccess();
  return { endedOnServer };
}

/** Chrome can stop the worker mid-connect, leaving a key that is in no use. */
export async function endLoose(): Promise<void> {
  const loose = await readLoose();
  if (!loose) return;
  const ended = await endConnection(loose);
  // Kept while the server is away, so the next start can end it.
  if (ended && (await readLoose())?.clientId === loose.clientId) await writeLoose(null);
}

/** Also clears up after a sign-in that was cancelled, or a server left while signed out. */
async function keepOnlyNeededAccess(): Promise<void> {
  const needed = [await readConnection(), await readLoose()].map((c) => c && hostPermission(c.origin));
  const { origins = [] } = await browser.permissions.getAll();
  for (const host of origins.filter((host) => !needed.includes(host))) {
    try {
      await browser.permissions.remove({ origins: [host] });
    } catch (error) {
      // Access granted by the manifest or by company policy cannot be given back.
      console.warn('Chrome kept access to a server', error);
    }
  }
}
