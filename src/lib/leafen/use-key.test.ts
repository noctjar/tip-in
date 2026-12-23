import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { refresh, useKey } from './auth';

const ORIGIN = 'https://notes.example';
const KEY = `lmc_${'a'.repeat(43)}`;
const fetchMock = vi.fn<(url: string, init: RequestInit) => Promise<Response>>();
const denied = () => new Response(JSON.stringify({ error: { code: 'LEAFEN_MCP_SCOPE_DENIED' } }), { status: 403 });
const yes = () => new Response(null, { status: 204 });
/** What Leafen answers when asked whether the key reaches each scope. */
const reaches = (structure: () => Response, content: () => Response) =>
  fetchMock.mockImplementation(async (url) => (url.endsWith('scope=structure') ? structure() : content()));

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

it('takes a key that can only change content, also out of the address Leafen shows', async () => {
  reaches(denied, yes);
  for (const pasted of [` ${KEY}\n`, `leafen-mcp+${ORIGIN}/mcp?v=1#key=${KEY}`]) {
    expect(await useKey(ORIGIN, pasted)).toMatchObject({ origin: ORIGIN, accessToken: KEY, pasted: true });
  }
});

it.each([
  ['can do more', yes, yes, 'far more than save clips'],
  ['can only read', denied, denied, 'cannot save clips'],
  ['has ended', () => new Response('{}', { status: 401 }), yes, 'does not accept'],
  ['gets an unclear answer', () => new Response('{}', { status: 403 }), yes, 'did not answer the way Leafen does'],
  ['gets a page instead of an answer', () => new Response('<p>hi', { status: 200 }), yes, 'did not answer the way Leafen does'],
])('refuses a key that %s', async (_, structure, content, sentence) => {
  reaches(structure, content);
  await expect(useKey(ORIGIN, KEY)).rejects.toThrow(sentence);
});

it('sends nothing for text that is no key, or a key made for another server', async () => {
  for (const pasted of ['hello', `${KEY}x`, `leafen-mcp+https://other.example/mcp?v=1#key=${KEY}`, `leafen-mcp+http://notes.example/mcp?v=1#key=${KEY}`]) {
    const problem = await useKey(ORIGIN, pasted).catch((error: Error) => error);
    expect(problem).toBeInstanceOf(Error);
    expect(String(problem)).not.toContain(KEY);
  }
  expect(fetchMock).not.toHaveBeenCalled();
});

it('never tries to renew a pasted key', async () => {
  reaches(denied, yes);
  const connection = await useKey(ORIGIN, KEY);
  fetchMock.mockClear();
  await expect(refresh(connection)).rejects.toMatchObject({ signedOut: true });
  expect(fetchMock).not.toHaveBeenCalled();
});
