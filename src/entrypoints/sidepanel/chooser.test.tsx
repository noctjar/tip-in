// @vitest-environment happy-dom
import { render } from 'preact';
import { act } from 'preact/test-utils';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { browser } from 'wxt/browser';
import type { Home, Place, Reply, Request, Tile } from '@/lib/view';
import { Chooser, detail } from './Chooser';

const page = (title: string): Place => ({ workspaceId: 'w', workspaceName: 'Studio', pageId: title, title });
const homes: Home[] = [
  { workspaceId: 'w', workspaceName: 'Studio', kind: 'teamspace', id: 't', name: 'Paper' },
  { workspaceId: 'w', workspaceName: 'Studio', kind: 'private', id: '', name: '' },
];
const ok = (value: unknown): Reply<unknown> => ({ ok: true, value });
const recent = [page('One'), page('Two'), page('Three')];

let root: HTMLElement;
let sent: Request[];
let answer: (request: Request) => Reply<unknown> | Promise<Reply<unknown>>;
const onClose = vi.fn();
const onChosen = vi.fn();

const usual = (request: Request) =>
  ok(request.type === 'homes' ? homes : request.type === 'places' ? recent : null);
const wait = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
const all = (selector: string) => [...root.querySelectorAll<HTMLElement>(selector)];
const one = (selector: string) => all(selector)[0]!;
const button = (text: string) => all('button').find((item) => item.textContent?.trim() === text)!;
const click = async (item: HTMLElement) => {
  await act(async () => item.click());
  await wait(1);
};
const press = (key: string, target = one('.search input')) =>
  act(async () => void target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })));
const type = (text: string, selector = '.search input') =>
  act(async () => {
    const input = one(selector) as HTMLInputElement;
    input.value = text;
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
const chosen = () => sent.flatMap((request) => (request.type === 'set-place' ? [request.place.title] : []));
const created = () => sent.flatMap((request) => (request.type === 'new-page' ? [request] : []));

async function open(workspaces = [{ id: 'w', name: 'Studio' }], tiles: Tile[] = []) {
  await act(async () =>
    render(
      <Chooser workspaces={workspaces} place={page('Two')} tiles={tiles} notice="" onClose={onClose} onChosen={onChosen} />,
      root,
    ),
  );
  await wait(1);
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  root = document.body.appendChild(document.createElement('div'));
  sent = [];
  answer = usual;
  vi.spyOn(browser.runtime, 'sendMessage').mockImplementation((async (request: Request) => {
    sent.push(request);
    return answer(request);
  }) as never);
});

afterEach(() => {
  act(() => render(null, root));
  root.remove();
  vi.useRealTimers();
});

test('waits for a pause in typing, then asks once', async () => {
  await open();
  await type('s');
  await wait(150);
  await type('sea');
  await wait(199);
  expect(sent.filter((r) => r.type === 'places')).toHaveLength(1);
  await wait(1);
  expect(sent.at(-1)).toEqual({ type: 'places', query: 'sea', workspaceId: null });
});

test('an answer to an older question is ignored', async () => {
  const waiting = new Map<string, (reply: Reply<unknown>) => void>();
  answer = (request) =>
    request.type === 'places' && request.query
      ? new Promise((resolve) => waiting.set(request.query, resolve))
      : usual(request);
  await open();
  await type('old');
  await wait(200);
  await type('new');
  await wait(200);
  await act(async () => waiting.get('new')!(ok([page('New')])));
  await act(async () => waiting.get('old')!(ok([page('Old')])));
  expect(all('[role=option] b').map((item) => item.textContent)).toEqual(['New']);
});

test('Enter picks nothing while the list still answers the older question', async () => {
  await open();
  await press('ArrowDown');
  await type('sea');
  await press('Enter');
  expect(chosen()).toEqual([]);
});

test('arrow keys move through the list and Enter picks', async () => {
  await open();
  const input = one('.search input');
  expect(document.activeElement).toBe(input);
  await press('Enter');
  expect(chosen()).toEqual([]);
  await press('ArrowDown');
  await press('ArrowDown');
  const active = document.getElementById(input.getAttribute('aria-activedescendant')!)!;
  expect(active.querySelector('b')!.textContent).toBe('Two');
  await press('ArrowUp');
  await press('ArrowUp');
  await press('Enter');
  expect(chosen()).toEqual(['Three']);
  expect(onChosen).toHaveBeenCalledOnce();
});

test('the page reached shows its last clip, which stays until another page with clips is reached', async () => {
  const clip = (id: string, title: string, more: Partial<Tile> = {}): Tile => ({
    id, place: page(title), text: `words ${id}`, source: { title: '', url: 'https://www.a.example/x' }, savedAt: Date.now(), status: 'saved', ...more,
  });
  await open(undefined, [clip('gone', 'One', { missing: 'gone' }), clip('failed', 'One', { status: 'failed' }), clip('a', 'One'), clip('older', 'One'), clip('b', 'Three')]);
  const peeks = () => all('.peek').map((peek) => [peek.closest('.row')!.querySelector('b')!.textContent, peek.textContent]);
  expect(peeks()).toEqual([]);
  await press('ArrowDown');
  expect(peeks()).toEqual([['One', 'words aa.example, today']]);
  await press('ArrowDown');
  expect(peeks()).toEqual([['One', 'words aa.example, today']]);
  await press('ArrowDown');
  expect(peeks()).toEqual([['Three', 'words ba.example, today']]);
});

test('the first result is ready for Enter after typing', async () => {
  await open();
  await type('o');
  await wait(200);
  await press('Enter');
  expect(chosen()).toEqual(['One']);
});

test('Escape clears the search, then closes', async () => {
  await open();
  await type('o');
  await press('Escape');
  expect((one('.search input') as HTMLInputElement).value).toBe('');
  expect(onClose).not.toHaveBeenCalled();
  await press('Escape');
  expect(onClose).toHaveBeenCalledOnce();
});

test('a workspace filter appears only when there are several', async () => {
  await open();
  expect(all('.filters')).toHaveLength(0);
  expect(one('.row small').textContent).toBe('Page');
  act(() => render(null, root));
  await open([{ id: 'w', name: 'Studio' }, { id: 'v', name: 'Club' }]);
  expect(one('.row small').textContent).toBe('Studio > One');
  await click(button('Club'));
  await wait(1);
  expect(sent.at(-1)).toEqual({ type: 'places', query: '', workspaceId: 'v' });
});

test('trying the same new page again keeps its id, and a change makes a new one', async () => {
  answer = (request) => (request.type === 'new-page' ? { ok: false, problem: 'No answer.', signedOut: false } : usual(request));
  await open();
  await type('Sea');
  await click(button('New page'));
  expect((one('#new-title') as HTMLInputElement).value).toBe('Sea');
  await click(button('Create'));
  expect(one('.new .notice').textContent).toBe('No answer.');
  await click(button('Create'));
  await type('Seaweed', '#new-title');
  await click(button('Create'));
  await click(button('Change'));
  await click(all('.home input')[1]!);
  await click(button('Done'));
  await click(button('Create'));
  const [first, again, retitled, moved] = created();
  expect(again).toEqual(first);
  expect(first).toMatchObject({ title: 'Sea', home: homes[0] });
  expect(retitled).toMatchObject({ title: 'Seaweed', home: homes[0] });
  expect(moved).toMatchObject({ title: 'Seaweed', home: homes[1] });
  expect(new Set([first!.id, retitled!.id, moved!.id]).size).toBe(3);
  expect(onChosen).not.toHaveBeenCalled();
});

test('nothing found offers a page with that title, and Escape only leaves the form', async () => {
  answer = (request) => (request.type === 'places' ? ok(request.query ? [] : recent) : usual(request));
  await open();
  await type('Sea');
  await wait(200);
  await click(button('Make a page called “Sea”'));
  await press('Escape', one('#new-title'));
  expect(all('#new-title')).toHaveLength(0);
  expect((one('.search input') as HTMLInputElement).value).toBe('Sea');
  await click(button('Make a page called “Sea”'));
  await click(button('Create'));
  expect(created()).toHaveLength(1);
  expect(onChosen).toHaveBeenCalledOnce();
});

test('a row says where its page sits, keeping the two ends when it is deep', () => {
  expect(detail({ ...page('Hell yeah'), path: ['Frick yeah'] }, false)).toBe('Frick yeah > Hell yeah');
  expect(detail({ ...page('D'), path: ['A', 'B', 'C'] }, false)).toBe('A > ... > C > D');
  expect(detail({ ...page('List'), kind: 'database', path: ['A'] }, false)).toBe('A > List (database)');
});
