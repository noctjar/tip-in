import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ClipBlock } from '@/lib/clip';
import type { Connection } from '@/lib/vault';
import type { FieldValue, Home, Place } from '@/lib/view';
import { createClient, ownPageOf } from './client';
import { keptTo } from './request';

const API = '/api/leafen/v1';
const ORIGIN = 'https://notes.example';
const fetchMock = vi.fn<(url: string, init: RequestInit) => Promise<Response>>();
const json = (value: unknown, status = 200, headers = {}) =>
  new Response(JSON.stringify(value), { status, headers });
const bearer = (init: RequestInit) => new Headers(init.headers).get('Authorization');
const isRefresh = (url: string) => url.endsWith('/oauth/token');
const newKeys = () =>
  json({
    access_token: 'lmo_new',
    refresh_token: 'lmr_new',
    token_type: 'Bearer',
    expires_in: 3600,
    scope: 'content',
  });

let stored: Connection | null;
let events: string[];
const pictures = new Map<string, Blob>();
const client = createClient({
  read: async () => stored,
  write: async (c) => {
    await Promise.resolve();
    stored = c;
    events.push(`stored ${c.accessToken}`);
  },
  readPicture: async (name) => pictures.get(name) ?? null,
});

beforeEach(() => {
  stored = {
    origin: ORIGIN,
    issuer: ORIGIN,
    clientId: 'lmc_client_1',
    accessToken: 'lmo_old',
    refreshToken: 'lmr_old',
    expiresAt: Date.now() + 3_600_000,
  };
  events = [];
  pictures.clear();
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  for (const [url, init] of fetchMock.mock.calls) {
    expect(new URL(url).origin).toBe(ORIGIN);
    expect(init).toMatchObject({ credentials: 'omit', redirect: 'error' });
  }
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const expiredKeyServer = async (url: string, init: RequestInit) => {
  if (isRefresh(url)) return newKeys();
  events.push(`used ${bearer(init)}`);
  if (bearer(init) !== 'Bearer lmo_new') {
    return json({ error: { code: 'LEAFEN_USER_KEY_INVALID' } }, 401);
  }
  return json({ displayName: 'Test Person', workspaces: [] });
};

it('renews once for two parallel 401s and stores the key before using it', async () => {
  fetchMock.mockImplementation(expiredKeyServer);
  await Promise.all([client.profile(), client.workspaces()]);
  expect(fetchMock.mock.calls.filter(([url]) => isRefresh(url))).toHaveLength(1);
  expect(events.indexOf('stored lmo_new')).toBeLessThan(events.indexOf('used Bearer lmo_new'));
  expect(stored?.refreshToken).toBe('lmr_new');
});

it('renews before use when under a minute remains', async () => {
  if (stored) stored.expiresAt = Date.now() + 30_000;
  fetchMock.mockImplementation(expiredKeyServer);
  await client.profile();
  expect(events).toEqual(['stored lmo_new', 'used Bearer lmo_new']);
});

it('does not bring a key back after a disconnect', async () => {
  fetchMock.mockImplementation(async (url, init) => {
    if (isRefresh(url)) stored = null;
    return expiredKeyServer(url, init);
  });
  await expect(client.profile()).rejects.toMatchObject({ signedOut: true });
  expect(stored).toBeNull();
});

it('gives up when a fresh key is refused too', async () => {
  fetchMock.mockImplementation(async (url) =>
    isRefresh(url) ? newKeys() : json({ error: { code: 'LEAFEN_USER_KEY_INVALID' } }, 401),
  );
  await expect(client.profile()).rejects.toMatchObject({ signedOut: true });
  expect(fetchMock).toHaveBeenCalledTimes(3);
});

const blocks: ClipBlock[] = [
  { type: 'quote', spans: [{ text: 'Hello', bold: true }] },
  { type: 'code', spans: [{ text: 'x = 1' }] },
];
const source = { title: 'A page', url: 'https://a.example/' };
const place: Place = { workspaceId: 'w1', workspaceName: 'One', pageId: 'page1', title: 'Notes' };
const database: Place = { ...place, pageId: 'db1', kind: 'database' };
const clip = { id: 'clip1', title: 'Hello', savedAt: 1_700_000_000_000, blocks, source };
const bodies = () => fetchMock.mock.calls.map(([, init]) => String(init.body));

it('sends the identical body when retried, by itself or by the person', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout'] });
  fetchMock
    .mockResolvedValueOnce(json({}, 503, { 'Retry-After': '2' }))
    .mockImplementation(async () => json({}, 201));
  const first = client.save(place, clip);
  await vi.waitFor(() => expect(vi.getTimerCount()).toBe(1));
  await vi.advanceTimersByTimeAsync(2000);
  expect(await first).toBe(3);
  await client.save(place, clip);

  expect(bodies()).toHaveLength(3);
  expect(new Set(bodies()).size).toBe(1);
  const sent = JSON.parse(bodies()[0] ?? '');
  expect(sent.mutationId).toBe('clip:clip1:body:0');
  expect(sent.operations[0].block.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-8[0-9a-f]{3}-[0-9a-f]{12}$/);
  expect(new Set(sent.operations.map((o: { block: { id: string } }) => o.block.id)).size).toBe(3);
  expect(sent.textUpdates[2].spans).toEqual([
    { text: 'From ' },
    { text: 'A page', link: 'https://a.example/' },
  ]);
});

it('does not wait longer than ten seconds', async () => {
  fetchMock.mockResolvedValue(json({}, 429, { 'Retry-After': '60' }));
  await expect(client.profile()).rejects.toThrow('busy');
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

it('splits a long clip into ordered mutations', async () => {
  fetchMock.mockImplementation(async () => json({}, 201));
  const long = Array.from({ length: 1000 }, (): ClipBlock => ({ type: 'paragraph', spans: [{ text: 'a' }] }));
  await client.save(place, { ...clip, blocks: long });
  const sent = bodies().map((body) => JSON.parse(body));
  expect(sent.map((m) => m.mutationId)).toEqual(['clip:clip1:body:0', 'clip:clip1:body:1']);
  expect(sent.map((m) => m.operations.length)).toEqual([1000, 1]);
});

it('refuses a page id that would change the path', async () => {
  await expect(client.save({ ...place, pageId: '..' }, clip)).rejects.toThrow('outside');
  expect(fetchMock).not.toHaveBeenCalled();
});

it('explains known errors and quotes unknown ones', async () => {
  fetchMock.mockResolvedValueOnce(json({ error: { code: 'LEAFEN_PAGE_LOCKED' } }, 423));
  await expect(client.save(place, clip)).rejects.toThrow('locked');
  fetchMock.mockResolvedValueOnce(json({ error: { code: 'LEAFEN_NEW', message: 'Odd.' } }, 400));
  await expect(client.save(place, clip)).rejects.toThrow('Odd.');
});

const refusal = (code: string, status = 409) => json({ error: { code } }, status);
/** Answers by the end of the path, and by 'POST ' plus it for writes. */
const serve = (answers: Record<string, unknown>) =>
  fetchMock.mockImplementation(async (url, init) => {
    const { pathname } = new URL(url);
    const key = Object.keys(answers).find((k) =>
      init.method === 'POST' ? k === `POST ${pathname.slice(API.length)}` : k === pathname.slice(API.length),
    );
    if (key === undefined) throw new Error(`Unexpected ${init.method} ${url}`);
    const answer = answers[key];
    return answer instanceof Response ? answer.clone() : json(answer);
  });
const posts = () =>
  fetchMock.mock.calls
    .filter(([, init]) => init.method === 'POST')
    .map(([url, init]) => ({ path: new URL(url).pathname.slice(API.length), body: JSON.parse(String(init.body)) }));

it('lists recent places newest first, with a fallback for a quiet workspace', async () => {
  serve({
    '/workspaces/w1/recent-edits': {
      edits: [
        { pageId: 'old', title: '', editedAt: '2026-01-01 10:00:00.000Z' },
        { pageId: 'db', title: 'Table', pageKind: 'database', editedAt: '2026-01-04T10:00:00Z' },
      ],
    },
    '/workspaces/w2/recent-edits': { edits: [] },
    '/workspaces/w2/search': {
      results: [{ page: { id: 'new', title: 'Plans', kind: 'page', updatedAt: '2026-01-02T10:00:00Z' } }],
    },
  });
  const both = [
    { id: 'w1', name: 'One' },
    { id: 'w2', name: 'Two' },
  ];
  expect(await client.places(both, '  ')).toEqual([
    { workspaceId: 'w1', workspaceName: 'One', pageId: 'db', title: 'Table', kind: 'database' },
    { workspaceId: 'w2', workspaceName: 'Two', pageId: 'new', title: 'Plans' },
    { workspaceId: 'w1', workspaceName: 'One', pageId: 'old', title: 'Untitled' },
  ]);
});

const one = [{ id: 'w1', name: 'One' }];

it('tells which pages a place sits inside, outermost first', async () => {
  serve({
    '/workspaces/w1/page-paths': {
      paths: {
        a: [
          { kind: 'page', title: 'Frick yeah' },
          { kind: 'database', title: '' },
          { kind: 'source', title: 'Hidden layer' },
        ],
      },
    },
  });
  const at = (pageId: string) => ({ workspaceId: 'w1', workspaceName: 'One', pageId, title: pageId });
  expect(await client.withPaths([at('a'), at('top')])).toEqual([
    { ...at('a'), path: ['Frick yeah', 'Untitled'] },
    { ...at('top'), path: [] },
  ]);
});

it('searches in server order and leaves out what cannot be saved to', async () => {
  serve({
    '/workspaces/w1/search': {
      results: [
        { page: { id: 'b', title: 'B', kind: 'page' }, row: { rowId: 'b' } },
        { page: { id: 'locked', isLocked: true } },
        { page: { id: 'trashed', inTrash: true } },
        { page: { id: 'template' }, row: { template: true } },
        { page: { id: 'host', kind: 'page' }, database: { pageId: 'host' } },
        { page: { id: 'a', title: 'A', kind: 'database' }, database: { pageId: 'a' } },
        { page: { id: 'b', title: 'B', kind: 'page' } },
      ],
    },
  });
  const found = await client.places(one, ` ${'é'.repeat(300)} `);
  expect(found.map(({ pageId, kind }) => [pageId, kind])).toEqual([
    ['b', undefined],
    ['a', 'database'],
  ]);
  const asked = new URL(fetchMock.mock.calls[0]?.[0] ?? '').searchParams;
  expect(asked.get('q')).toBe('é'.repeat(256));
  expect(asked.get('limit')).toBe('12');
});

it('asks an indexing server once more and no further', async () => {
  serve({ '/workspaces/w1/search': { results: [], indexing: true, indexCursor: 'more' } });
  expect(await client.places(one, 'x')).toEqual([]);
  expect(fetchMock).toHaveBeenCalledTimes(2);
});

it('finds nothing for a query without words', async () => {
  serve({ '/workspaces/w1/search': refusal('LEAFEN_WORKSPACE_SEARCH_INVALID', 400) });
  expect(await client.places(one, '!!!')).toEqual([]);
});

it('offers joined teamspaces that take pages, then a private home', async () => {
  const pages = [
    {
      teamspaces: [
        { id: 't1', name: 'Team' },
        { id: 't2', name: 'Look only' },
        { id: 't3', name: 'Old', archivedAt: '2026-01-01' },
      ],
      decisions: [
        { teamspaceId: 't1', joined: true, pageRole: 'full_access' },
        { teamspaceId: 't2', joined: true, pageRole: 'view' },
        { teamspaceId: 't3', joined: true, pageRole: 'full_access' },
      ],
      nextCursor: 'n',
    },
    {
      teamspaces: [
        { id: 't4', name: 'Second' },
        { id: 't5', name: 'Not joined' },
      ],
      decisions: [
        { teamspaceId: 't4', joined: true, pageRole: 'edit' },
        { teamspaceId: 't5', joined: false, pageRole: 'edit' },
      ],
    },
  ];
  fetchMock.mockImplementation(async (url) => json(pages[url.includes('cursor=n') ? 1 : 0]));
  const homes = await client.homes(one);
  expect(homes.map(({ kind, id, name }) => [kind, id, name])).toEqual([
    ['teamspace', 't1', 'Team'],
    ['teamspace', 't4', 'Second'],
    ['private', '', 'Private'],
  ]);
});

const home = (kind: Home['kind'], id: string): Home => ({
  workspaceId: 'w1',
  workspaceName: 'One',
  kind,
  id,
  name: 'x',
});

it('makes a page where asked, the same way each time', async () => {
  serve({ 'POST /pages': { page: { id: 'p1', title: 'Plans', kind: 'page' } } });
  const made = await client.createPage('p1', ' Plans ', home('teamspace', 't1'));
  expect(made).toEqual({ workspaceId: 'w1', workspaceName: 'One', pageId: 'p1', title: 'Plans' });
  await client.createPage('p1', ' Plans ', home('teamspace', 't1'));
  await client.createPage('p1', 'Plans', home('page', 'up'));
  await client.createPage('p1', 'Plans', home('private', ''));
  const common = { requestId: 'p1', pageId: 'p1', workspaceId: 'w1', title: 'Plans' };
  expect(posts().map(({ body }) => body)).toEqual([
    { ...common, parentId: '', teamspaceId: 't1' },
    { ...common, parentId: '', teamspaceId: 't1' },
    { ...common, parentId: 'up' },
    { ...common, parentId: '' },
  ]);
});

it('never makes a page private by accident', async () => {
  await expect(client.createPage('p1', 'x', home('teamspace', ' '))).rejects.toThrow('Choose where');
  await expect(client.createPage('p1', 'x', home('page', ''))).rejects.toThrow('Choose where');
  expect(fetchMock).not.toHaveBeenCalled();
});

it('refuses a place that cannot be written', async () => {
  const check = (access: unknown, lock: unknown = {}) => {
    fetchMock.mockImplementation(async (url) =>
      json(url.endsWith('/lock') ? lock : url.includes('accessOnly') ? access : { inTrash: true }),
    );
    return client.checkPlace(place);
  };
  await expect(check({ canEdit: true })).resolves.toBeUndefined();
  await expect(check({ canEdit: true }, { locked: true, unlockedForMe: true })).resolves.toBeUndefined();
  await expect(check({ canEdit: true }, { locked: true })).rejects.toThrow('locked');
  await expect(check({ canEdit: false })).rejects.toThrow('Trash');
  await expect(check({ canEdit: false, busy: 'move' })).rejects.toThrow('still working');
});

const schema = {
  items: [
    { kind: 'dataSource', value: { id: 'linked', pageId: 'elsewhere' } },
    { kind: 'dataSource', value: { id: 's1', pageId: 'db1' } },
    { kind: 'property', value: { id: 'u0', dataSourceId: 'linked', type: 'url', position: 'a' } },
    { kind: 'property', value: { id: 'u2', dataSourceId: 's1', type: 'url', position: 'c' } },
    { kind: 'property', value: { id: 'u1', dataSourceId: 's1', type: 'url', position: 'b' } },
    { kind: 'property', value: { id: 't', dataSourceId: 's1', type: 'title', position: 'a' } },
  ],
  hasMore: false,
};
/** A database that keeps rows, so a retry sees what an earlier try left. */
function databaseServer() {
  const rows = new Set<string>();
  const failing = { row: false, body: false };
  fetchMock.mockImplementation(async (url, init) => {
    const path = new URL(url).pathname.slice(API.length);
    if (init.method !== 'POST') {
      if (path === '/pages/db1/content-graph') return json(schema);
      return rows.has(path.slice(7)) ? json({ canEdit: true }) : refusal('LEAFEN_PAGE_NOT_FOUND', 404);
    }
    if (path.startsWith('/pages/db1/')) {
      rows.add(JSON.parse(String(init.body)).operations[0].row.id);
      if (failing.row) throw new TypeError('lost');
    } else if (failing.body) throw new TypeError('lost');
    return json({}, 201);
  });
  return failing;
}

it('saves to a database as a row with its title and link, then the body', async () => {
  databaseServer();
  expect(await client.save(database, clip)).toBe(3);
  const [row, body] = posts();
  expect(row?.path).toBe('/pages/db1/content-graph/mutations');
  expect(row?.body.mutationId).toBe('clip:clip1:row');
  const made = row?.body.operations[0].row;
  expect(made).toMatchObject({
    dataSourceId: 's1',
    values: { t: { type: 'title', value: 'Hello' }, u1: { type: 'url', value: 'https://a.example/' } },
  });
  expect(Object.keys(made.values)).toHaveLength(2);
  expect(made.position > '~z').toBe(true);
  expect(body?.path).toBe(`/pages/${made.id}/content-graph/mutations`);
});

it.each(['row', 'body'] as const)('makes one row when the answer to the %s was lost', async (part) => {
  const failing = databaseServer();
  failing[part] = true;
  await expect(client.save(database, clip)).rejects.toThrow('Could not reach');
  failing[part] = false;
  expect(await client.save(database, clip)).toBe(3);
  expect(posts().filter(({ path }) => path.startsWith('/pages/db1/'))).toHaveLength(1);
});

it('carries on when Leafen already took the row under another shape', async () => {
  let first = true;
  fetchMock.mockImplementation(async (url, init) => {
    if (init.method !== 'POST') {
      return url.includes('accessOnly') ? refusal('LEAFEN_PAGE_NOT_FOUND', 404) : json(schema);
    }
    if (!first) return json({}, 201);
    first = false;
    return refusal('LEAFEN_GRAPH_MUTATION_ID_REUSED');
  });
  expect(await client.save(database, clip)).toBe(3);
});

/** What the page holds after a save, as Leafen reads it back. */
async function savedPage() {
  fetchMock.mockImplementation(async () => json({}, 201));
  await client.save(place, clip);
  const { operations, textUpdates } = posts()[0]?.body as {
    operations: { block: { id: string } }[];
    textUpdates: { spans: { text: string }[] }[];
  };
  fetchMock.mockClear();
  const block = (id: string, text: string, parentId: string | null = null) => ({
    kind: 'block',
    value: { id, parentId, content: { text } },
  });
  const ours = operations.map((operation, i) =>
    block(operation.block.id, textUpdates[i]?.spans.map(({ text }) => text).join('') ?? ''),
  );
  const show = (items: unknown[]) =>
    serve({
      '/pages/page1/content-graph': { items, snapshotRevision: 7, hasMore: false },
      'POST /pages/page1/content-graph/mutations': { graphRevision: 8 },
    });
  return { ours, block, show };
}

it('undoes exactly the blocks of the clip that are still there', async () => {
  const { ours, block, show } = await savedPage();
  show([block('mine', 'Hello'), ...ours.slice(1)]);
  await client.undo(place, 'clip1', 3, undefined);
  expect(posts()).toHaveLength(1);
  expect(posts()[0]?.body).toMatchObject({
    baseGraphRevision: 7,
    operations: ours.slice(1).map(({ value }) => ({ kind: 'deleteBlock', deletion: { blockId: value.id } })),
  });
  show([block('mine', 'Hello')]);
  fetchMock.mockClear();
  await client.undo(place, 'clip1', 3, undefined);
  expect(posts()).toHaveLength(0);
});

it('leaves a clip the person has written in', async () => {
  const { ours, block, show } = await savedPage();
  const [first, ...rest] = ours;
  if (!first) throw new Error('Nothing was saved');
  show([block(first.value.id, `${first.value.content.text} and my words`), ...rest]);
  await expect(client.undo(place, 'clip1', 3, undefined)).rejects.toThrow('changed in Leafen');
  show([...ours, block('mine', 'nested', first.value.id)]);
  await expect(client.undo(place, 'clip1', 3, undefined)).rejects.toThrow('changed in Leafen');
  expect(posts()).toHaveLength(0);
});

it('puts the row in the Trash, and counts a deleted one as done only if the database is there', async () => {
  databaseServer();
  await client.save(database, clip);
  const id = posts()[0]?.body.operations[0].row.id;
  fetchMock.mockClear();
  const trash = `POST /database-rows/${id}/page/trash`;
  serve({ [trash]: {} });
  await client.undo(database, 'clip1', 3, undefined);
  expect(posts()[0]?.body).toMatchObject({ asHeld: true });

  const gone = refusal('LEAFEN_DATABASE_ROW_PAGE_NOT_FOUND', 404);
  serve({ [trash]: gone, '/pages/db1': { canEdit: true } });
  await client.undo(database, 'clip1', 3, undefined);
  serve({ [trash]: gone, '/pages/db1': refusal('LEAFEN_PAGE_NOT_FOUND', 404) });
  await expect(client.undo(database, 'clip1', 3, undefined)).rejects.toThrow('gone');
});

const setTitle = (was: string | undefined, title: string) =>
  client.saveDetails(place, 'clip1', 3, { was, title, values: {} });

/** The clip on its page with a title heading above it, as Leafen reads it back. */
async function titledPage(title: string) {
  const page = await savedPage();
  page.show(page.ours);
  await setTitle(undefined, title);
  const made = posts()[0]?.body;
  fetchMock.mockClear();
  const heading = (text: string) => page.block(made.operations[0].block.id, text);
  const under = (above: string | null) =>
    page.ours.map((item, i) => (i === 0 ? { ...item, value: { ...item.value, afterId: above } } : item));
  return { ...page, made, heading, under };
}

it('puts a title right above the clip, wherever that is', async () => {
  const { made, ours, show } = await titledPage('Mine');
  expect(made).toMatchObject({
    baseGraphRevision: 7,
    operations: [{ kind: 'upsertBlock', block: { type: 'heading_3', parentId: null, position: 'a0' } }],
    textUpdates: [{ spans: [{ text: 'Mine' }] }],
  });
  show(ours.slice(1).map((item) => ({ ...item, value: { ...item.value, parentId: 'column', afterId: 'above' } })));
  await setTitle(undefined, 'Mine');
  expect(posts()[0]?.body.operations[0].block).toEqual({
    id: made.operations[0].block.id, parentId: 'column', afterId: 'above', type: 'heading_3', content: {},
  });
  show([]);
  await expect(setTitle(undefined, 'Mine')).rejects.toThrow('no longer on its page');
});

it('swaps, removes and does not repeat a title', async () => {
  const { heading, under, show } = await titledPage('Mine');
  const old = heading('Mine');
  const page = [old, ...under(old.value.id)];
  show(page);
  await setTitle(undefined, 'Mine');
  expect(posts()).toHaveLength(0);
  // The panel never heard that the first title was saved.
  await setTitle(undefined, 'Better');
  expect(posts()[0]?.body.operations).toMatchObject([
    { kind: 'upsertBlock', block: { afterId: old.value.id } },
    { kind: 'deleteBlock', deletion: { blockId: old.value.id } },
  ]);
  fetchMock.mockClear();
  await setTitle('Mine', '');
  expect(posts()[0]?.body.operations).toEqual([{ kind: 'deleteBlock', deletion: { blockId: old.value.id } }]);
});

it('undoes the title too, and leaves one changed in Leafen alone', async () => {
  const { heading, under, show, block } = await titledPage('Mine');
  const id = heading('').value.id;
  show([heading('Mine'), ...under(id)]);
  await client.undo(place, 'clip1', 3, 'Mine');
  expect(posts()[0]?.body.operations).toHaveLength(4);
  fetchMock.mockClear();
  for (const page of [
    [heading('Theirs'), ...under(id)],
    [heading('Mine'), block('inside', 'x', id), ...under(id)],
  ]) {
    show(page);
    await expect(setTitle('Mine', 'Other')).rejects.toThrow('changed in Leafen');
    await expect(setTitle('Mine', '')).rejects.toThrow('changed in Leafen');
    await expect(client.undo(place, 'clip1', 3, 'Mine')).rejects.toThrow('changed in Leafen');
  }
  expect(posts()).toHaveLength(0);
});

/** The clip's row in a database with a column of each kind. */
async function detailedRow(over: { row?: object; accessRole?: string } = {}) {
  databaseServer();
  await client.save(database, clip);
  const [made, body] = posts();
  const id = made?.body.operations[0].row.id;
  const last = body?.body.operations[2].block.id;
  fetchMock.mockClear();
  const options = [{ id: 'o1', name: 'One' }, { id: 'o2', name: 'Two' }];
  const property = (key: string, type: string, more = {}) => ({ id: key, name: key.toUpperCase(), type, config: {}, ...more });
  serve({
    [`/database-rows/${id}/page`]: {
      accessRole: 'edit',
      properties: [
        property('t', 'title'),
        property('note', 'rich_text'),
        property('marked', 'rich_text'),
        property('n', 'number'),
        property('pick', 'select', { config: { options } }),
        property('many', 'multi_select', { config: { options } }),
        property('day', 'date'),
        property('span', 'date'),
        property('done', 'checkbox'),
        property('link', 'url'),
        property('mail', 'email'),
        property('shut', 'number', { access: { restricted: true, level: 'view' } }),
        property('held', 'number'),
      ],
      row: {
        readOnlyValues: ['held'],
        values: {
          t: { value: 'Row', spans: [{ text: 'Row', bold: true }] },
          note: { value: 'Hi' },
          marked: { value: 'Hi', spans: [{ text: 'Hi', bold: true }] },
          day: { value: { start: '2026-02-28' } },
          span: { value: { start: '2026-02-28', end: '2026-03-02' } },
          link: { value: 'https://a.example/' },
        },
        ...over.row,
      },
      ...(over.accessRole && { accessRole: over.accessRole }),
    },
    [`/pages/${id}/content-graph`]: {
      items: [{ kind: 'block', value: { id: last, content: { rich: [{ text: 'A page', link: 'https://a.example/' }] } } }],
    },
    [`POST /database-rows/${id}/page/values`]: {},
  });
}
const fill = (title: string, values: Record<string, FieldValue>, was = 'Row') =>
  client.saveDetails(database, 'clip1', 3, { was, title, values });

it('never puts back a row title that changed in Leafen while the form was open', async () => {
  await detailedRow();
  await fill('Older name', { n: 3 }, 'Older name');
  expect(Object.keys(posts()[0]?.body.values)).toEqual(['n']);
  fetchMock.mockClear();
  await expect(fill('Mine', { n: 3 }, 'Older name')).rejects.toThrow('changed in Leafen');
  expect(posts()).toEqual([]);
});

it('lists the fields the panel can edit without harm', async () => {
  await detailedRow();
  const { title, fields } = await client.details(database, 'clip1', 'old');
  expect(title).toBe('Row');
  expect(fields.map(({ id, type, value }) => [id, type, value])).toEqual([
    ['note', 'text', 'Hi'],
    ['n', 'number', null],
    ['pick', 'select', null],
    ['many', 'multi_select', null],
    ['day', 'date', '2026-02-28'],
    ['done', 'checkbox', false],
    ['link', 'url', 'https://a.example/'],
  ]);
  expect(new URL(fetchMock.mock.calls[0]?.[0] ?? '').searchParams.get('options')).toBe('all');
  expect(await client.details(place, 'clip1', undefined)).toEqual({ title: '', fields: [] });
});

it('writes only what changed and says what is filled in', async () => {
  await detailedRow();
  expect(await fill('Row', { n: 0, pick: 'o2', many: ['o1', 'o2'], day: '2026-03-01', done: true })).toEqual([
    { name: 'NOTE', value: 'Hi' },
    { name: 'N', value: '0' },
    { name: 'PICK', value: 'Two' },
    { name: 'MANY', value: 'One, Two' },
    { name: 'DAY', value: '2026-03-01' },
    { name: 'DONE', value: 'Yes' },
  ]);
  expect(posts()[0]?.body.values).toEqual({
    n: { type: 'number', value: 0 },
    pick: { type: 'select', value: 'o2' },
    many: { type: 'multi_select', value: ['o1', 'o2'] },
    day: { type: 'date', value: { start: '2026-03-01' } },
    done: { type: 'checkbox', value: true },
  });
  expect(await fill('New', { note: '', day: null })).toEqual([]);
  expect(posts()[1]?.body.values).toEqual({
    note: { type: 'rich_text', value: null },
    day: { type: 'date', value: null },
    t: { type: 'title', value: 'New' },
  });
});

it.each<[string, Record<string, FieldValue>, string]>([
  [' ', {}, 'needs a title'],
  ['Row', { n: 'x' }, 'number'],
  ['Row', { pick: 'gone' }, 'no longer'],
  ['Row', { many: ['o1', 'gone'] }, 'no longer'],
  ['Row', { day: '2026-02-31' }, 'date'],
  ['Row', { link: 'javascript:alert(1)' }, 'web address'],
  ['Row', { span: '2026-01-01' }, 'meanwhile'],
])('refuses to write %j with %j', async (title, values, problem) => {
  await detailedRow();
  await expect(fill(title, values)).rejects.toThrow(problem);
  expect(posts()).toHaveLength(0);
});

it('says why a row cannot be changed', async () => {
  await detailedRow({ row: { trashedAt: '2026-01-01' } });
  await expect(client.details(database, 'clip1', undefined)).rejects.toThrow('Trash');
  await detailedRow({ accessRole: 'view' });
  await expect(client.details(database, 'clip1', undefined)).rejects.toThrow('not change it');
});

const MiB = 1024 * 1024;
const picture = (name: string, alt = '', size = 4, type = 'image/png'): ClipBlock => {
  pictures.set(name, new Blob([new Uint8Array(size)], { type }));
  return { type: 'image', picture: name, alt };
};
const withPictures = (...made: ClipBlock[]) => ({ ...clip, blocks: made });

/** Leafen's files and one page: a request id gives its file again until that file is deleted. */
function fileServer() {
  const files = new Map<string, string>();
  const deleted = new Set<string>();
  const parts: string[] = [];
  const seen = { names: [] as string[], atOnce: 0, most: 0, bodies: [] as string[] };
  let losing = -1;
  const fileFor = (requestId: string) => {
    const id = files.get(requestId) ?? `file${files.size}`;
    files.set(requestId, id);
    return deleted.has(id) ? refusal('LEAFEN_FILE_UPLOAD_UNAVAILABLE', 503) : json({ id, file: { id } }, 201);
  };
  const answer = async (path: string, init: RequestInit) => {
    if (path === '/files') {
      const form = init.body as FormData;
      seen.names.push((form.get('file') as File).name);
      expect(form.get('pageId')).toBe('page1');
      seen.most = Math.max(seen.most, ++seen.atOnce);
      await new Promise((resolve) => setTimeout(resolve, 1));
      seen.atOnce--;
      return fileFor(String(form.get('requestId')));
    }
    if (path === '/files/uploads') return json({ uploadId: 'up', nextPart: parts.length }, 201);
    if (path.endsWith('/complete')) return fileFor(JSON.parse(String(init.body)).requestId);
    if (init.method === 'PUT') {
      expect(path).toBe(`/files/uploads/up/parts/${parts.length}`);
      expect(new Headers(init.headers).get('X-Leafen-Part-SHA256')).toMatch(/^[0-9a-f]{64}$/);
      parts.push(String((init.body as Blob).size));
      return json({});
    }
    seen.bodies.push(String(init.body));
    return json({}, 201);
  };
  fetchMock.mockImplementation(async (url, init) => {
    expect(bearer(init)).toBe('Bearer lmo_old');
    const done = await answer(new URL(url).pathname.slice(API.length), init);
    if (losing-- === 0) throw new TypeError('lost');
    return done;
  });
  return { files, deleted, parts, seen, lose: (step: number) => (losing = step) };
}

it('uploads pictures, then writes them in order among the text', async () => {
  const { seen } = fileServer();
  const [text] = blocks;
  if (!text) throw new Error('No text');
  const mixed = withPictures(picture('a', '../"Sea/weed".jpg '), text, picture('b', '', 4, 'image/svg+xml'));
  expect(await client.save(place, mixed)).toBe(4);
  expect(seen.names).toEqual(['Sea weed.png', 'picture.svg']);
  const sent = JSON.parse(seen.bodies[0] ?? '');
  expect(sent.operations.map(({ block }: { block: object }) => block)).toMatchObject([
    { type: 'image', content: { fileId: 'file0', altText: '../"Sea/weed".jpg ' } },
    { type: 'quote' },
    { type: 'image', content: { fileId: 'file1', altText: '' } },
    { type: 'paragraph' },
  ]);
  expect(sent.textUpdates).toHaveLength(2);
});

it('sends a hundred pictures, three at a time', async () => {
  const { files, seen } = fileServer();
  await client.save(place, withPictures(...Array.from({ length: 100 }, (_, i) => picture(`p${i}`))));
  expect(files.size).toBe(100);
  expect(seen.most).toBe(3);
});

it.each([0, 1, 2, 3, 4])('makes one file and one block when answer %i of a large picture was lost', async (step) => {
  const { files, parts, seen, lose } = fileServer();
  const large = withPictures(picture('a', '', 9 * MiB));
  lose(step);
  await expect(client.save(place, large)).rejects.toThrow('Could not reach');
  await client.save(place, large);
  expect(files.size).toBe(1);
  expect(parts).toEqual([String(8 * MiB), String(MiB)]);
  expect(new Set(seen.bodies).size).toBe(1);
});

it('sends a picture again when Leafen has deleted its file', async () => {
  const { files, deleted, seen } = fileServer();
  const one = withPictures(picture('a'));
  await client.save(place, one);
  deleted.add('file0');
  await client.save(place, one);
  await client.save(place, one);
  expect([...files.keys()]).toEqual(['clip:clip1:file:0', 'clip:clip1:file:0:1']);
  expect(seen.bodies.at(-1)).toContain('file1');
});

it('makes no row when a picture is missing, too large or refused', async () => {
  fetchMock.mockImplementation(async () => refusal('LEAFEN_ORGANIZATION_STORAGE_LIMIT_EXCEEDED', 413));
  const save = (...made: ClipBlock[]) => client.save(database, withPictures(...made));
  await expect(save({ type: 'image', picture: 'gone', alt: '' })).rejects.toThrow('Save it again');
  await expect(save(picture('a', '', 26 * MiB))).rejects.toThrow('25 MB');
  expect(fetchMock).not.toHaveBeenCalled();
  await expect(save(picture('a'))).rejects.toThrow('storage is full');
  fetchMock.mockImplementation(async () => new Response('<h1>413</h1>', { status: 413 }));
  await expect(save(picture('a'))).rejects.toThrow('picture is too large');
  fetchMock.mockImplementation(async () => refusal('LEAFEN_WORKSPACE_NOT_FOUND', 404));
  await expect(save(picture('a'))).rejects.toThrow('only be allowed to view');
  fetchMock.mockImplementation(async () => refusal('ORGANIZATION_DLP_POLICY_BLOCKED', 400));
  await expect(save(picture('a'))).rejects.toThrow('policy');
  expect(fetchMock.mock.calls.every(([url]) => url.endsWith('/files'))).toBe(true);
});

it('undoes a picture only as it was saved', async () => {
  const { seen } = fileServer();
  await client.save(place, { ...withPictures(picture('a', ' Two  words ')), source: null });
  const { id } = JSON.parse(seen.bodies[0] ?? '').operations[0].block;
  const undo = (content: object, mark?: string) => {
    serve({
      '/pages/page1/content-graph': { items: [{ kind: 'block', value: { id, type: 'image', content } }] },
      'POST /pages/page1/content-graph/mutations': {},
    });
    return client.undo(place, 'clip1', 1, undefined, mark);
  };
  const saved = { fileId: 'file0', altText: 'Two  words' };
  fetchMock.mockClear();
  await expect(undo({ ...saved, fileId: 'theirs' })).rejects.toThrow('changed in Leafen');
  await expect(undo({ ...saved, caption: [{ text: 'Mine' }] })).rejects.toThrow('changed in Leafen');
  expect(posts()).toHaveLength(0);
  const captioned = { ...saved, caption: [{ text: 'Ours' }] };
  await undo(captioned, 'file0Two  wordsOurs');
  await expect(undo({ ...captioned, fileId: 'theirs' }, 'file0Two  wordsOurs')).rejects.toThrow('changed in Leafen');
  fetchMock.mockClear();
  await undo({ ...saved, sizedWidth: 200 });
  expect(posts()[0]?.body.operations).toEqual([{ kind: 'deleteBlock', deletion: { blockId: id } }]);
});

it('changes only the picture words the person changed', async () => {
  const { seen } = fileServer();
  await client.save(place, { ...withPictures(picture('a', 'Sea')), source: null });
  const { id } = JSON.parse(seen.bodies[0] ?? '').operations[0].block;
  const onPage = (content: object) => {
    const block = { id, parentId: null, afterId: 'before', type: 'image', content };
    serve({
      '/pages/page1/content-graph': { items: [{ kind: 'block', value: block }], snapshotRevision: 7 },
      'POST /pages/page1/content-graph/mutations': {},
    });
    fetchMock.mockClear();
  };
  const was = { caption: '', alt: 'Sea' };
  const describeAs = (caption: string, alt = 'Sea') =>
    client.describePicture(place, 'clip1', { was, now: { caption, alt } });

  onPage({ fileId: 'file0', altText: 'Sea', sizedWidth: 200 });
  expect((await client.details(place, 'clip1', undefined, true)).picture).toEqual(was);
  expect(await describeAs(' Weed ')).toEqual({ caption: 'Weed', alt: 'Sea', mark: 'file0SeaWeed' });
  expect(posts()[0]?.body).toMatchObject({
    baseGraphRevision: 7,
    operations: [
      {
        kind: 'upsertBlock',
        block: { id, afterId: 'before', content: { fileId: 'file0', altText: 'Sea', caption: [{ text: 'Weed' }], sizedWidth: 200 } },
      },
    ],
  });

  // A retry after a lost answer finds the words there already.
  onPage({ fileId: 'file0', altText: 'Sea', caption: [{ text: 'Weed' }] });
  await describeAs('Weed');
  expect(posts()).toHaveLength(0);
  await expect(describeAs('Other')).rejects.toThrow('changed in Leafen');
  expect(await describeAs('', 'Coast')).toMatchObject({ caption: 'Weed', alt: 'Coast' });
});

it.each([
  ['LEAFEN_USER_KEY_SCOPE', 403],
  ['LEAFEN_API_ROUTE_NOT_FOUND', 404],
])('says a server is too old when it answers %s for the workspaces', async (code, status) => {
  fetchMock.mockImplementation(async () => refusal(code, status));
  await expect(client.workspaces()).rejects.toThrow('0.10.2 or newer');
});

const article: ClipBlock[] = [
  { type: 'paragraph', spans: [{ text: 'Intro' }] },
  { type: 'table', header: true, rows: [[[{ text: 'Year' }], [{ text: 'Part' }]], [[{ text: '1843' }], []]] },
  { type: 'code', spans: [{ text: 'x' }], language: 'ts' },
];
const pageClip = (own: boolean) => ({ ...clip, blocks: article, page: { title: 'Sun prints', own } });
const missing = () => json({ error: { code: 'LEAFEN_PAGE_NOT_FOUND' } }, 404);

it('makes one page inside the chosen one for an article, and leaves it alone on a retry', async () => {
  const own = await ownPageOf('clip1');
  let made = false;
  fetchMock.mockImplementation(async (url, init) => {
    if (url.endsWith(`/pages/${own}?accessOnly=1`)) return made ? json({}) : missing();
    if (url.endsWith('/pages') && init.method === 'POST') made = true;
    return json({ page: { id: own } });
  });
  expect(await client.save(place, pageClip(true))).toBe(6);
  await client.save(place, pageClip(true));
  const sent = posts();
  expect(sent.filter(({ body }) => body.pageId)).toEqual([
    expect.objectContaining({ body: expect.objectContaining({ pageId: own, parentId: 'page1', title: 'Sun prints' }) }),
  ]);
  expect(fetchMock.mock.calls.some(([url]) => url.includes('/pages/page1/content-graph'))).toBe(false);
});

it('puts rows under their table, with the title above an article added to the end', async () => {
  fetchMock.mockImplementation(async () => json({}));
  expect(await client.save(place, pageClip(false))).toBe(7);
  const made = posts()[0]?.body.operations.map(({ block }: { block: Record<string, unknown> }) => block);
  expect(made.map(({ type }: { type: string }) => type)).toEqual([
    'heading_1', 'paragraph', 'table', 'table_row', 'table_row', 'code', 'paragraph',
  ]);
  const [, , table, first, second, code] = made;
  expect(table.content).toEqual({ tableWidth: 2, hasColumnHeader: true, hasRowHeader: false });
  expect([first.parentId, second.parentId]).toEqual([table.id, table.id]);
  expect(second.content.cells).toEqual([[{ text: '1843' }], []]);
  expect(code).toMatchObject({ parentId: null, content: { language: 'typescript' } });
});

it('splits a change that holds too much text', async () => {
  fetchMock.mockImplementation(async () => json({}));
  const long: ClipBlock[] = Array.from({ length: 5 }, () => ({ type: 'paragraph', spans: [{ text: 'x'.repeat(90_000) }] }));
  await client.save(place, { ...clip, blocks: long });
  expect(posts().map(({ body }) => body.operations.length)).toEqual([2, 2, 2]);
});

it('trashes only the page made for the article, and once', async () => {
  const own = await ownPageOf('clip1');
  const answer = (page: unknown) =>
    fetchMock.mockImplementation(async (url) => (url.endsWith(`/pages/${own}`) ? json(page) : json({})));
  answer({ cursor: 4, inTrash: false });
  await client.trashOwnPage(place, 'clip1');
  const [url, init] = fetchMock.mock.lastCall ?? [];
  expect(url).toContain(`/pages/${own}/metadata`);
  expect(init?.method).toBe('PATCH');
  expect(JSON.parse(String(init?.body))).toMatchObject({ baseCursor: 4, inTrash: true });
  fetchMock.mockClear();
  answer({ cursor: 5, inTrash: true });
  await client.trashOwnPage(place, 'clip1');
  expect(fetchMock).toHaveBeenCalledOnce();
  fetchMock.mockImplementation(async () => missing());
  await expect(client.trashOwnPage(place, 'clip1')).rejects.toThrow('gone');
});

it('does not write over a page title changed in Leafen', async () => {
  fetchMock.mockImplementation(async () => json({ cursor: 1, title: 'Theirs' }));
  await expect(client.renameOwnPage('clip1', 'Sun prints', 'Mine')).rejects.toThrow('changed in Leafen');
  await expect(client.renameOwnPage('clip1', 'Theirs', ' ')).rejects.toThrow('needs a title');
  await client.renameOwnPage('clip1', 'Theirs', 'Mine');
  expect(JSON.parse(String(fetchMock.mock.lastCall?.[1].body))).toMatchObject({ title: 'Mine', baseCursor: 1 });
});

it('sends nothing more of a save once somebody else connects', async () => {
  const store = { read: async () => stored, write: async () => {}, readPicture: async () => null };
  const started = stored;
  const kept = createClient(keptTo(store, started));
  const long: ClipBlock[] = Array.from({ length: 5 }, () => ({ type: 'paragraph', spans: [{ text: 'x'.repeat(90_000) }] }));
  fetchMock.mockImplementation(async () => {
    if (started) stored = { ...started, clientId: 'lmc_client_2', accessToken: 'lmo_theirs' };
    return json({});
  });
  await expect(kept.save(place, { ...clip, blocks: long })).rejects.toThrow('connection to Leafen changed');
  expect(fetchMock).toHaveBeenCalledOnce();
  expect(bearer(fetchMock.mock.calls[0]?.[1] ?? {})).toBe('Bearer lmo_old');
});

it('tells where each clip is now, looking above a page for the Trash', async () => {
  const own = await ownPageOf('own');
  const under = await ownPageOf('under');
  await client.save(place, clip).catch(() => {});
  fetchMock.mockClear();
  const pages: Record<string, unknown> = {
    page1: { parentId: '' }, trashed: { inTrash: true, parentId: '' }, [own]: { inTrash: true, parentId: 'page1' }, [under]: { parentId: 'trashed' }, bare: { parentId: 'hidden' },
  };
  fetchMock.mockImplementation(async (url) => {
    const { pathname } = new URL(url);
    if (pathname.endsWith('/content-graph')) return json({ items: [] });
    const page = pages[decodeURIComponent(pathname.split('/').at(-1) ?? '')];
    return page ? json(page) : missing();
  });
  const at = (id: string, pageId: string, more = {}) => ({ id, place: { ...place, pageId }, blocks: 2, ...more });
  const { found, page } = await client.standing(
    [at('own', 'page1', { page: { open: own } }), at('under', 'page1', { page: { open: under } }), at('never', 'page1', { page: { open: 'nowhere' } }), at('free', 'bare', { page: { open: 'bare' } }), at('taken-off', 'page1')],
    'trashed',
  );
  expect(Object.fromEntries(found)).toEqual({ own: 'trash', under: 'trash', never: 'gone', free: 'here', 'taken-off': 'gone' });
  expect(page).toBe('trash');
  expect(posts()).toHaveLength(0);
});

it('takes a server that does not answer for no news at all', async () => {
  fetchMock.mockImplementation(async () => {
    throw new TypeError('Failed to fetch');
  });
  await expect(client.standing([{ id: 'a', place, blocks: 1 }], 'page1')).rejects.toThrow();
  fetchMock.mockImplementation(async () => json({ error: { code: 'ODD' } }, 500));
  await expect(client.standing([{ id: 'a', place, blocks: 1 }])).rejects.toThrow();
});

it('tells a server that is off from one that refuses, also behind a proxy', async () => {
  const { Unreachable } = await import('@/lib/problem');
  const outcome = async (answer: () => Promise<Response>) => {
    fetchMock.mockImplementation(answer);
    return client.save(place, clip).catch((error: unknown) => error instanceof Unreachable);
  };
  expect(await outcome(async () => Promise.reject(new TypeError('Failed to fetch')))).toBe(true);
  expect(await outcome(async () => new Response('<h1>Bad gateway</h1>', { status: 502 }))).toBe(true);
  expect(await outcome(async () => json({ error: { code: 'LEAFEN_PAGE_LOCKED' } }, 409))).toBe(false);
  expect(await outcome(async () => json({}, 500))).toBe(false);
  if (stored) stored.expiresAt = 0;
  expect(await outcome(async () => new Response('', { status: 504 }))).toBe(true);
});
