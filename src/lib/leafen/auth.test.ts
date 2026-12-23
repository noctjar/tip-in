import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { browser } from 'wxt/browser';
import type { Connection } from '@/lib/vault';
import { endConnection, findServer, refresh, signIn } from './auth';

const ORIGIN = 'https://notes.example';
const REDIRECT = 'https://abc.chromiumapp.org/';
const connection: Connection = {
  origin: ORIGIN,
  issuer: ORIGIN,
  clientId: 'lmc_client_1',
  accessToken: 'lmo_old',
  refreshToken: 'lmr_old',
  expiresAt: 0,
};

const fetchMock = vi.fn<(url: string, init: RequestInit) => Promise<Response>>();
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status });
const urls = () => fetchMock.mock.calls.map(([url]) => url);

let discovery: Record<string, string>;
let keys: Record<string, unknown>;
let answer: (authorize: URL) => string;

beforeEach(() => {
  discovery = {
    issuer: ORIGIN,
    authorization_endpoint: `${ORIGIN}/oauth/authorize`,
    token_endpoint: `${ORIGIN}/oauth/token`,
    registration_endpoint: `${ORIGIN}/oauth/register`,
  };
  keys = {
    access_token: 'lmo_new',
    refresh_token: 'lmr_new',
    token_type: 'Bearer',
    expires_in: 3600,
    scope: 'content',
  };
  answer = (url) => `${REDIRECT}?code=c1&state=${url.searchParams.get('state')}&iss=${ORIGIN}`;
  fetchMock.mockReset().mockImplementation(async (url) => {
    if (url.endsWith('/oauth-authorization-server')) return json(discovery);
    if (url.endsWith('/register')) return json({ client_id: 'lmc_client_1' }, 201);
    if (url.endsWith('/token')) return json(keys);
    if (url.endsWith('/connections/current')) return new Response(null, { status: 204 });
    throw new Error(`Unexpected request to ${url}`);
  });
  vi.stubGlobal('fetch', fetchMock);
  vi.spyOn(browser.identity, 'getRedirectURL').mockReturnValue(REDIRECT);
  vi.spyOn(browser.identity, 'launchWebAuthFlow').mockImplementation((async ({
    url,
  }: {
    url: string;
  }) => answer(new URL(url))) as typeof browser.identity.launchWebAuthFlow);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('signIn', () => {
  it('asks for content on the native API with PKCE and returns the connection', async () => {
    let asked = new URLSearchParams();
    const reply = answer;
    answer = (url) => {
      asked = url.searchParams;
      return reply(url);
    };
    expect(await signIn(ORIGIN)).toMatchObject({
      origin: ORIGIN,
      accessToken: 'lmo_new',
      refreshToken: 'lmr_new',
    });
    expect(asked.get('scope')).toBe('content');
    expect(asked.get('resource')).toBe(`${ORIGIN}/api/leafen/v1`);

    const form = fetchMock.mock.calls.at(-1)?.[1].body as URLSearchParams;
    const digest = await crypto.subtle.digest(
      'SHA-256',
      new TextEncoder().encode(form.get('code_verifier') ?? ''),
    );
    expect(asked.get('code_challenge')).toBe(Buffer.from(digest).toString('base64url'));
  });

  it.each(['issuer', 'authorization_endpoint', 'token_endpoint', 'registration_endpoint'])(
    'stops when %s is on another origin',
    async (field) => {
      discovery[field] = 'https://evil.example/x';
      await expect(signIn(ORIGIN)).rejects.toThrow('at https://evil.example. Connect to that');
      expect(urls()).toHaveLength(1);
      expect(browser.identity.launchWebAuthFlow).not.toHaveBeenCalled();
    },
  );

  it('never suggests http to someone who typed https', async () => {
    discovery.issuer = 'http://notes.example';
    await expect(signIn(ORIGIN)).rejects.toThrow('LEAFEN_PUBLIC_URL');
  });

  it.each([
    `${REDIRECT}?code=c1&state=wrong&iss=${ORIGIN}`,
    `${REDIRECT}?code=c1&iss=${ORIGIN}`,
  ])('refuses a wrong state: %s', async (returned) => {
    answer = () => returned;
    await expect(signIn(ORIGIN)).rejects.toThrow('did not match');
    expect(urls().some((url) => url.endsWith('/token'))).toBe(false);
  });

  it('refuses a wrong iss', async () => {
    answer = (url) => `${REDIRECT}?code=c&state=${url.searchParams.get('state')}&iss=https://e.example`;
    await expect(signIn(ORIGIN)).rejects.toThrow('did not match');
  });

  it.each([{ scope: 'admin' }, { scope: 'content admin' }, { scope: undefined }, { token_type: 'mac' }])(
    'refuses and ends a key with %j',
    async (change) => {
      Object.assign(keys, change);
      await expect(signIn(ORIGIN)).rejects.toThrow('different kind of access');
      expect(fetchMock.mock.calls.at(-1)?.[1].method).toBe('DELETE');
    },
  );

  it('is calm when the person closes the window', async () => {
    vi.mocked(browser.identity.launchWebAuthFlow).mockRejectedValue(
      new Error('The user did not approve access.'),
    );
    await expect(signIn(ORIGIN)).rejects.toThrow('Nothing was connected');
  });
});

describe('refresh', () => {
  it('ends the connection only on invalid_grant', async () => {
    fetchMock.mockResolvedValueOnce(json({ error: 'invalid_grant' }, 400));
    await expect(refresh(connection)).rejects.toMatchObject({ signedOut: true });
    fetchMock.mockResolvedValueOnce(json({}, 503));
    await expect(refresh(connection)).rejects.toMatchObject({ signedOut: false });
    fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await expect(refresh(connection)).rejects.toMatchObject({ signedOut: false });
  });

  it('refuses a key that grew', async () => {
    keys.scope = 'admin';
    await expect(refresh(connection)).rejects.toThrow('may do');
  });
});

describe('endConnection', () => {
  it('renews an expired key so the connection really ends', async () => {
    fetchMock.mockResolvedValueOnce(json({}, 401));
    expect(await endConnection(connection)).toBe(true);
    expect(new Headers(fetchMock.mock.calls.at(-1)?.[1].headers).get('Authorization')).toBe(
      'Bearer lmo_new',
    );
  });

  it('says so when the server was not told', async () => {
    fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    expect(await endConnection(connection)).toBe(false);
    fetchMock.mockResolvedValueOnce(json({}, 500));
    expect(await endConnection(connection)).toBe(false);
  });
});

describe('findServer', () => {
  const secure = { origin: 'https://box', reach: 'encrypted' } as const;
  const plain = { origin: 'http://box', reach: 'local-network' } as const;

  it('returns the first address that answers as Leafen', async () => {
    fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    fetchMock.mockResolvedValueOnce(json({ collaboration: 'ygo', database: 'data.db' }));
    expect(await findServer([secure, plain])).toEqual(plain);
  });

  it('returns null for some other server', async () => {
    fetchMock.mockResolvedValueOnce(new Response('<html>'));
    expect(await findServer([secure])).toBeNull();
  });
});
