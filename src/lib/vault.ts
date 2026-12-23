import { browser } from 'wxt/browser';

/** A signed-in Leafen server. Only the background worker may read this. */
export interface Connection {
  /** Every request with the key goes here and nowhere else. */
  origin: string;
  /** The address Leafen named at sign-in. A change means signing in again. */
  issuer: string;
  clientId: string;
  accessToken: string;
  refreshToken: string;
  /** Epoch milliseconds. */
  expiresAt: number;
  /** A key the person made in Leafen. It cannot be renewed, so refreshToken is empty. */
  pasted?: true;
}

const KEY = 'connection';

/**
 * Shuts content scripts out of extension storage. They run beside untrusted
 * pages, and storage.local is open to them until this is called.
 */
export function lockStorage(): Promise<void> {
  return browser.storage.local.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' });
}

export async function readConnection(): Promise<Connection | null> {
  const stored = await browser.storage.local.get(KEY);
  return (stored[KEY] as Connection | undefined) ?? null;
}

/** Local, never sync: a second device reusing a refresh token ends the connection. */
export function writeConnection(connection: Connection): Promise<void> {
  return browser.storage.local.set({ [KEY]: connection });
}

/** A key that is not in use and still has to be ended on its server. */
const LOOSE = 'loose';

export async function readLoose(): Promise<Connection | null> {
  const stored = await browser.storage.local.get(LOOSE);
  return (stored[LOOSE] as Connection | null | undefined) ?? null;
}

export function writeLoose(connection: Connection | null): Promise<void> {
  return browser.storage.local.set({ [LOOSE]: connection });
}

export function forgetConnection(): Promise<void> {
  return browser.storage.local.remove(KEY);
}
