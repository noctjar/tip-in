import { browser } from 'wxt/browser';
import { Problem, Unreachable } from '@/lib/problem';
import type { ServerAddress } from '@/lib/server-address';
import type { Connection } from '@/lib/vault';

export const API = '/api/leafen/v1';

const SCOPE = 'content';
const TRY_AGAIN = 'Wait a minute, then try again.';
const NOT_LEAFEN = 'This server did not answer the way Leafen does. Check the address and try again.';

type Json = Record<string, unknown>;

/**
 * Every request to Leafen goes through here. The address must be on the
 * approved origin and already in its final form, so an id like '..' cannot
 * move a request to another path.
 */
export async function callServer(
  origin: string,
  url: string,
  init: RequestInit = {},
): Promise<Response> {
  const target = new URL(url);
  if (target.origin !== origin || target.href !== url) {
    throw new Error('Refused a request outside the approved Leafen address.');
  }
  try {
    return await fetch(url, {
      signal: AbortSignal.timeout(30_000),
      ...init,
      credentials: 'omit',
      redirect: 'error',
      cache: 'no-store',
    });
  } catch (cause) {
    throw unreachable(cause);
  }
}

/** The JSON object in an answer, or an empty one when it holds something else. */
export async function readJson(response: Response): Promise<Json> {
  let text: string;
  try {
    text = await response.text();
  } catch (cause) {
    throw unreachable(cause);
  }
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === 'object' && value !== null ? (value as Json) : {};
  } catch {
    // A proxy in front of Leafen may answer with a web page.
    return {};
  }
}

/** A proxy answers for a server that is off, with 502 or more and no word from Leafen itself. */
export const isAway = (status: number, code?: unknown) => status >= 502 && !code;

export function unreachable(cause: unknown): Unreachable {
  const problem = new Unreachable(
    'Could not reach Leafen. Check that the server is on and that you are connected, then try again.',
  );
  problem.cause = cause;
  return problem;
}

export async function findServer(
  candidates: ServerAddress[],
  signal?: AbortSignal,
): Promise<ServerAddress | null> {
  for (const candidate of candidates) {
    signal?.throwIfAborted();
    const timeout = AbortSignal.timeout(5_000);
    try {
      const response = await callServer(candidate.origin, `${candidate.origin}${API}/health`, {
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
      const health = await readJson(response);
      if (health.collaboration === 'ygo' && health.database === 'data.db') return candidate;
    } catch (error) {
      signal?.throwIfAborted();
      // No answer here only means the next address is worth trying.
      if (!(error instanceof Problem)) throw error;
    }
  }
  return null;
}

export async function signIn(origin: string): Promise<Connection> {
  const server = await discover(origin);
  const redirectUri = browser.identity.getRedirectURL();
  const clientId = await register(origin, server.registration, redirectUri);

  const verifier = randomText();
  const state = randomText();
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  const resource = server.issuer + API;

  const authorize = new URL(server.authorization);
  for (const [name, value] of Object.entries({
    response_type: 'code',
    client_id: clientId,
    redirect_uri: redirectUri,
    resource,
    scope: SCOPE,
    code_challenge: base64Url(new Uint8Array(digest)),
    code_challenge_method: 'S256',
    state,
  })) {
    authorize.searchParams.set(name, value);
  }

  const code = readCode(await openApproval(authorize.href), redirectUri, state, server.issuer);
  const response = await postForm(origin, server.token, {
    grant_type: 'authorization_code',
    code,
    client_id: clientId,
    redirect_uri: redirectUri,
    code_verifier: verifier,
    resource,
  });
  const answer = await readJson(response);
  if (response.status === 409) {
    throw new Problem(
      'Your Leafen account has too many connections. Remove one in Leafen under Settings, Features, Agents, then connect again.',
    );
  }
  if (!response.ok) throw signInFailed(response.status);

  const connection = { origin, issuer: server.issuer, clientId, ...readKeys(answer) };
  if (!hasRightAccess(answer)) {
    const ended = await endConnection(connection);
    throw new Problem(
      `Leafen gave a different kind of access than we asked for, so we did not connect.${
        ended ? '' : ' Remove the connection in Leafen under Settings, Features, Agents.'
      }`,
    );
  }
  return connection;
}

const NARROW = 'In Leafen, open the token and leave only the two tools below ticked, then try again.';

/** Checks a key made by hand. Leafen gives such a key everything its maker may do unless they narrow it. */
export async function useKey(origin: string, pasted: string): Promise<Connection> {
  const key = /(?<![\w-])lmc_[\w-]{43}(?![\w-])/.exec(pasted)?.[0];
  if (!key) throw new Problem('That is not a Leafen token. Copy the whole token, which starts with lmc_, and paste it again.');
  // Leafen also offers the key inside an address, and it must not go to another server than that one.
  const named = /https?:\/\/[^\s/?#]+/i.exec(pasted)?.[0];
  if (named && (!URL.canParse(named) || new URL(named).origin !== origin)) {
    throw new Problem(`That token is for ${named}. Connect to that address, or paste a token from this server.`);
  }
  const may = async (scope: string) => {
    const response = await callServer(origin, `${origin}${API}/mcp/connections/current?scope=${scope}`, {
      headers: { Authorization: `Bearer ${key}` },
    });
    if (response.status === 204) return true;
    const { error } = await readJson(response);
    const code = (error as Json | undefined)?.code;
    if (isAway(response.status, code)) throw unreachable(`Status ${response.status}`);
    if (response.status === 401) {
      throw new Problem('Leafen does not accept that token. It may have ended. Make a new one and paste that.');
    }
    // Anything else is no answer, and must never pass for "narrow enough".
    if (response.status !== 403 || code !== 'LEAFEN_MCP_SCOPE_DENIED') throw new Problem(NOT_LEAFEN);
    return false;
  };
  if (await may('structure')) {
    throw new Problem(`That token can do far more than save clips, so Tip-In did not keep it. ${NARROW}`);
  }
  if (!(await may(SCOPE))) throw new Problem(`That token cannot save clips. ${NARROW}`);
  return {
    origin,
    issuer: origin,
    clientId: `pasted:${crypto.randomUUID()}`,
    accessToken: key,
    refreshToken: '',
    expiresAt: Number.MAX_SAFE_INTEGER,
    pasted: true,
  };
}

export async function refresh(c: Connection): Promise<Connection> {
  if (c.pasted) throw new Problem('Your Leafen token has ended. Make a new one, then connect again.', true);
  const response = await postForm(c.origin, `${c.origin}/oauth/token`, {
    grant_type: 'refresh_token',
    refresh_token: c.refreshToken,
    client_id: c.clientId,
    resource: c.issuer + API,
  });
  const answer = await readJson(response);
  if (answer.error === 'invalid_grant') {
    throw new Problem('Your connection to Leafen has ended. Connect again to keep saving.', true);
  }
  if (isAway(response.status, answer.error)) throw unreachable(`Status ${response.status}`);
  if (!response.ok) {
    throw new Problem(`Leafen could not renew your connection just now. ${TRY_AGAIN}`);
  }
  const keys = readKeys(answer);
  if (!hasRightAccess(answer)) {
    throw new Problem(
      'Leafen changed what this connection may do, so we stopped. Disconnect, then connect again.',
    );
  }
  return { ...c, ...keys };
}

/** True only when the server says the connection is over. */
export async function endConnection(c: Connection): Promise<boolean> {
  try {
    const status = await sendEnd(c);
    if (status !== 401) return status === 204;
    // An access key also gets 401 once its hour is up, while the connection lives on.
    const again = await sendEnd(await refresh(c));
    return again === 204 || again === 401;
  } catch (error) {
    if (error instanceof Problem) return error.signedOut;
    throw error;
  }
}

async function sendEnd(c: Connection): Promise<number> {
  const response = await callServer(c.origin, `${c.origin}${API}/mcp/connections/current`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${c.accessToken}` },
  });
  return response.status;
}

async function discover(origin: string) {
  const response = await callServer(origin, `${origin}/.well-known/oauth-authorization-server`);
  const found = await readJson(response);
  if (!response.ok) throw new Problem(NOT_LEAFEN);

  const onOrigin = (value: unknown): string => {
    if (typeof value !== 'string' || !URL.canParse(value)) throw new Problem(NOT_LEAFEN);
    const url = new URL(value);
    if (url.origin === origin) return url.href;
    // Never talk someone out of https: this is a server set up behind a proxy.
    if (url.protocol !== 'https:' && origin.startsWith('https:')) {
      throw new Problem(
        'This Leafen server does not know its own https address. Ask whoever runs it to set LEAFEN_PUBLIC_URL, then connect again.',
      );
    }
    throw new Problem(
      `This Leafen server signs people in at ${url.origin}. Connect to that address instead.`,
    );
  };

  onOrigin(found.issuer);
  return {
    // Kept exactly as sent: Leafen compares it as text.
    issuer: found.issuer as string,
    authorization: onOrigin(found.authorization_endpoint),
    token: onOrigin(found.token_endpoint),
    registration: onOrigin(found.registration_endpoint),
  };
}

async function register(origin: string, url: string, redirectUri: string): Promise<string> {
  const response = await callServer(origin, url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      client_name: 'Tip-In for Leafen',
      redirect_uris: [redirectUri],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
    }),
  });
  const { client_id: clientId } = await readJson(response);
  if (response.status === 409) {
    throw new Problem(
      'This Leafen server has no room for another app. Ask whoever runs it to remove unused ones.',
    );
  }
  if (!response.ok) throw signInFailed(response.status);
  if (typeof clientId !== 'string' || !clientId) throw new Problem(NOT_LEAFEN);
  return clientId;
}

async function openApproval(url: string): Promise<string> {
  let returned: string | undefined;
  try {
    returned = await browser.identity.launchWebAuthFlow({ url, interactive: true });
  } catch (cause) {
    // Chrome tells these apart only by their wording.
    const problem = /could not be loaded/i.test(String(cause))
      ? new Problem("Leafen's sign-in page did not open. Check that the server is on, then try again.")
      : notConnected();
    problem.cause = cause;
    throw problem;
  }
  if (!returned) throw notConnected();
  return returned;
}

function readCode(returned: string, redirectUri: string, state: string, issuer: string): string {
  const answer = new URL(returned).searchParams;
  if (
    !returned.startsWith(redirectUri) ||
    answer.get('state') !== state ||
    answer.get('iss') !== issuer
  ) {
    throw new Problem(
      'The sign-in answer did not match the one we started, so we stopped. Connect again.',
    );
  }
  if (answer.get('error') === 'access_denied') throw notConnected();
  const code = answer.get('code');
  if (!code) throw new Problem('Leafen could not finish signing you in. Connect again.');
  return code;
}

function readKeys(answer: Json): Pick<Connection, 'accessToken' | 'refreshToken' | 'expiresAt'> {
  const { access_token: accessToken, refresh_token: refreshToken, expires_in: seconds } = answer;
  if (
    typeof accessToken !== 'string' ||
    !accessToken ||
    typeof refreshToken !== 'string' ||
    !refreshToken ||
    typeof seconds !== 'number'
  ) {
    throw new Problem(NOT_LEAFEN);
  }
  return { accessToken, refreshToken, expiresAt: Date.now() + seconds * 1000 };
}

function hasRightAccess(answer: Json): boolean {
  return answer.scope === SCOPE && String(answer.token_type).toLowerCase() === 'bearer';
}

function postForm(origin: string, url: string, fields: Record<string, string>): Promise<Response> {
  return callServer(origin, url, { method: 'POST', body: new URLSearchParams(fields) });
}

function notConnected(): Problem {
  return new Problem('Nothing was connected. You can try again whenever you like.');
}

function signInFailed(status: number): Problem {
  return new Problem(
    status === 429 || status === 503
      ? `Leafen is busy. ${TRY_AGAIN}`
      : 'Leafen could not finish signing you in. Connect again.',
  );
}

function randomText(): string {
  return base64Url(crypto.getRandomValues(new Uint8Array(32)));
}

function base64Url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replaceAll('=', '');
}
