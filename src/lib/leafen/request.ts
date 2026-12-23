import { Problem } from '@/lib/problem';
import type { Connection } from '@/lib/vault';
import { API, callServer, isAway, readJson, refresh, unreachable } from './auth';

export interface Store {
  read(): Promise<Connection | null>;
  write(c: Connection): Promise<void>;
}

/** A long save must end with the connection it began with, never go on to another person or server. */
export function keptTo<S extends Store>(store: S, started: Connection | null): S {
  return {
    ...store,
    async read() {
      const now = await store.read();
      if (now && (now.origin !== started?.origin || now.clientId !== started.clientId)) {
        throw new Problem('The connection to Leafen changed. Try again.');
      }
      return now;
    },
  };
}

export type Json = Record<string, unknown>;

/** Leafen understood the request and said no. The code tells which no. */
export class Refusal extends Problem {
  constructor(
    message: string,
    readonly code: unknown,
    signedOut = false,
  ) {
    super(message, signedOut);
  }
}

/** Leafen has the upload on record, but deleted its file since. Waiting does not bring it back. */
export const FILE_GONE = 'LEAFEN_FILE_UPLOAD_UNAVAILABLE';

const GONE = 'That page is gone, or you no longer have access to it. Choose another page.';
export const VIEW_ONLY = 'You can view that page but not add to it. Choose another page.';
export const LOCKED = 'That page is locked. Unlock it in Leafen or choose another page.';
export const IN_TRASH = 'That page is in the Trash. Restore it in Leafen or choose another page.';
const TOO_LARGE = 'This is too large to save in one go. Select less and try again.';
const BUSY = 'Leafen is busy. Wait a minute, then try again.';
export const PAGE_BUSY = 'Leafen is still working on that page. Wait a minute, then try again.';
const NOT_ALLOWED =
  "Your organization's policy does not allow this. Ask whoever manages it in Leafen.";
const NO_ACCESS = 'This connection is not allowed to do that. Disconnect, then connect again.';

const PROBLEMS: Record<string, string> = {
  LEAFEN_PERMISSION_DENIED: VIEW_ONLY,
  LEAFEN_PAGE_IN_TRASH: IN_TRASH,
  LEAFEN_DATABASE_ROW_PAGE_IN_TRASH:
    'The row for this clip is in the Trash. Restore it in Leafen, then try again.',
  LEAFEN_PAGE_LOCKED: LOCKED,
  LEAFEN_DATABASE_LOCKED: LOCKED,
  LEAFEN_DATABASE_LOCKED_NOT_UNLOCKABLE: LOCKED,
  LEAFEN_PAGE_NOT_FOUND: GONE,
  LEAFEN_PAGE_CREATE_PARENT_CONFLICT:
    'A page cannot be made there right now. Choose another place for it.',
  LEAFEN_PAGE_CREATE_IDENTITY_REUSED:
    'That page was already made with another title or place. Look for it in the list, or start a new page.',
  LEAFEN_GRAPH_REVISION_CONFLICT: 'That page changed just now. Try again.',
  LEAFEN_WORKSPACE_NOT_FOUND:
    'That workspace is gone, or this connection cannot reach it. Choose another page.',
  LEAFEN_REQUEST_TOO_LARGE: TOO_LARGE,
  LEAFEN_GRAPH_CHANGE_TOO_LARGE: TOO_LARGE,
  LEAFEN_PAGE_BUSY: PAGE_BUSY,
  LEAFEN_RATE_LIMITED: BUSY,
  LEAFEN_SERVER_BUSY: BUSY,
  LEAFEN_USER_KEY_POLICY: NOT_ALLOWED,
  ORGANIZATION_DLP_POLICY_BLOCKED: NOT_ALLOWED,
  LEAFEN_ORGANIZATION_STORAGE_LIMIT_EXCEEDED:
    'Your Leafen storage is full. Delete files you no longer need, or ask whoever manages it for more room.',
  LEAFEN_SERVER_DISK_LOW:
    'The Leafen server is out of disk space. Ask whoever runs it to make room, then try again.',
  LEAFEN_USER_KEY_SCOPE: NO_ACCESS,
  LEAFEN_USER_KEY_CLOSED: NO_ACCESS,
  413: TOO_LARGE,
  429: BUSY,
  503: BUSY,
};

/** For what is not a plain read or a JSON write. */
export interface Sending {
  method?: 'POST' | 'PUT' | 'PATCH';
  headers?: Record<string, string>;
  timeout?: number;
  /** Sentences that replace the usual ones, by code or status. */
  problems?: Record<string, string>;
}

/** Shared by every client: using one refresh token twice can end the connection. */
let renewing: Promise<Connection> | null = null;

export function createRequest(store: Store) {
  async function connection(): Promise<Connection> {
    const c = await store.read();
    if (!c) throw new Problem('You are not connected to Leafen. Connect first.', true);
    return c;
  }

  async function replaceKey(stale: Connection): Promise<Connection> {
    const current = await connection();
    // Another request may have renewed it while this one was in the air.
    if (current.accessToken !== stale.accessToken) return current;
    const next = await refresh(current);
    // Disconnecting meanwhile must win, or the key would come back.
    if ((await connection()).refreshToken !== current.refreshToken) {
      throw new Problem('The connection to Leafen changed. Try again.');
    }
    await store.write(next);
    return next;
  }

  async function renew(stale: Connection): Promise<Connection> {
    renewing ??= replaceKey(stale).finally(() => {
      renewing = null;
    });
    const next = await renewing;
    if (next.origin !== stale.origin || next.clientId !== stale.clientId) {
      throw new Problem('The connection to Leafen changed. Try again.');
    }
    return next;
  }

  return async function request(
    path: string,
    body?: string | FormData | Blob,
    { method = 'POST', headers, timeout, problems }: Sending = {},
  ): Promise<Json> {
    let c = await connection();
    if (c.expiresAt - Date.now() < 60_000) c = await renew(c);

    let renewed = false;
    let retries = 0;
    for (;;) {
      const response = await callServer(c.origin, c.origin + API + path, {
        method: body === undefined ? 'GET' : method,
        headers: {
          Accept: 'application/json',
          Authorization: `Bearer ${c.accessToken}`,
          ...(typeof body === 'string' && { 'Content-Type': 'application/json' }),
          ...headers,
        },
        body,
        ...(timeout && { signal: AbortSignal.timeout(timeout) }),
      });
      const answer = await readJson(response);
      if (response.ok) return answer;

      const error = (answer.error ?? {}) as Json;
      if (response.status === 401 && error.code === 'LEAFEN_USER_KEY_INVALID' && !renewed) {
        renewed = true;
        c = await renew(c);
        continue;
      }
      const mayPass = response.status === 429 || (response.status === 503 && error.code !== FILE_GONE);
      if (mayPass && retries < 2) {
        const seconds = Number(response.headers.get('Retry-After') ?? 2);
        if (seconds >= 0 && seconds <= 10) {
          retries += 1;
          await new Promise((resolve) => setTimeout(resolve, seconds * 1000));
          continue;
        }
      }
      if (isAway(response.status, error.code)) throw unreachable(`Status ${response.status}`);
      throw problemFrom(response.status, error, { ...PROBLEMS, ...problems });
    }
  };
}

function problemFrom(status: number, { code, message }: Json, problems: Record<string, string>): Refusal {
  if (status === 401) {
    return new Refusal('Leafen no longer accepts this connection. Connect again.', code, true);
  }
  const known = problems[String(code)] ?? problems[status];
  if (known) return new Refusal(known, code);
  if (typeof message === 'string' && message) return new Refusal(`Leafen refused this and said: ${message.slice(0, 300)}`, code);
  return new Refusal(`Leafen could not do that (error ${status}). Try again.`, code);
}
