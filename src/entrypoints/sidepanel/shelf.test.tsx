// @vitest-environment happy-dom
import { render } from 'preact';
import { act } from 'preact/test-utils';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import type { Tile } from '@/lib/view';
import { Shelf } from './Shelf';

const place = { workspaceId: 'w', workspaceName: 'W', pageId: 'p', title: 'Prints' };
let root: HTMLElement;
let finish: (done: boolean) => void;
const onUndo = vi.fn(() => new Promise<boolean>((resolve) => (finish = resolve)));
const onDiscard = vi.fn(async () => true);
const onOpened = vi.fn();
const show = (tiles: Tile[]) =>
  act(async () =>
    render(<Shelf place={place} tiles={tiles} asking={[]} dropping={false} onRetry={() => {}} onUndo={onUndo} onDiscard={onDiscard} onOpened={onOpened} />, root),
  );
const wait = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
const undo = () => root.querySelector<HTMLButtonElement>('.undo');

beforeEach(() => {
  for (const each of [onUndo, onDiscard, onOpened]) each.mockClear();
  vi.useFakeTimers();
  vi.stubGlobal('matchMedia', () => ({ matches: true }));
  root = document.body.appendChild(document.createElement('div'));
});
afterEach(() => {
  act(() => render(null, root));
  root.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

test('the saved tile stays large for ten seconds, and for as long as Undo runs', async () => {
  const tile: Tile = { id: 'a', place, text: 'words', source: null, savedAt: Date.now(), status: 'saved' };
  await show([tile]);
  await wait(9_000);
  await act(async () => undo()!.click());
  expect(onUndo).toHaveBeenCalledWith('a');
  expect(undo()!.disabled).toBe(true);
  expect(undo()!.textContent).toBe('Undoing');
  await wait(5_000);
  expect(undo()).not.toBeNull();

  await act(async () => finish(false));
  await wait(20);
  await act(async () => undo()?.blur());
  await wait(20);
  expect(undo()).toBeNull();
  expect(root.querySelector('.small')).not.toBeNull();
});

test('says politely where the clip was removed from', async () => {
  const tile: Tile = { id: 'a', place, text: 'words', source: null, savedAt: Date.now(), status: 'saved' };
  await show([tile]);
  await act(async () => undo()!.click());
  await show([]);
  await act(async () => finish(true));
  expect(root.querySelector('[role=status]')!.textContent).toBe('Removed from Prints');
});

const old = (id: string, more: Partial<Tile> = {}): Tile => ({
  id, place, text: `words ${id}`, source: null, savedAt: Date.now() - 1e9, status: 'saved', blocks: 1, ...more,
});
const button = (name: string) =>
  [...root.querySelectorAll('button')].find((each) => (each.getAttribute('aria-label') ?? each.textContent) === name);
const click = async (name: string) => {
  await act(async () => button(name)!.click());
  await wait(20);
};

test('an older clip opens where it was, stays open, and closes again', async () => {
  await show([old('a'), old('b')]);
  expect(root.querySelector('.large')).toBeNull();
  await click('Show this clip: words b');
  expect(root.querySelector('.large')!.textContent).toContain('words b');
  await wait(60_000);
  expect(root.querySelector('.large')!.textContent).toContain('words b');
  await click('Close this clip');
  expect(root.querySelector('.large')).toBeNull();
  expect(document.activeElement).toBe(button('Show this clip: words b'));
});

test('an older clip is removed only after a second yes', async () => {
  await show([old('a'), old('b')]);
  await click('Show this clip: words b');
  await click('Remove');
  expect(onUndo).not.toHaveBeenCalled();
  expect(root.querySelector('.ask')!.textContent).toContain('Delete this clip from Prints?');
  expect(document.activeElement).toBe(button('Keep it'));
  await click('Keep it');
  expect(root.querySelector('.ask')).toBeNull();
  await click('Remove');
  await click('Remove');
  expect(onUndo).toHaveBeenCalledExactlyOnceWith('b');
  await show([old('a')]);
  await act(async () => finish(true));
  expect(root.querySelector('.large')).toBeNull();
  expect(root.querySelector('[role=status]')!.textContent).toBe('Removed from Prints');
});

test('says when a removed page or row can be restored', async () => {
  await show([old('a', { page: { open: 'x' } }), old('b', { place: { ...place, kind: 'database' } })]);
  await click('Show this clip: words a');
  await click('Remove');
  expect(root.querySelector('.ask')!.textContent).toContain('Move this page to the Trash');
  await click('Close this clip');
  await click('Show this clip: words b');
  await click('Remove');
  expect(root.querySelector('.ask')!.textContent).toContain('Move this row to the Trash');
});

test('a new save takes the place of an opened clip', async () => {
  await show([old('a'), old('b')]);
  await click('Show this clip: words b');
  await show([old('c', { savedAt: Date.now() }), old('a'), old('b')]);
  expect(root.querySelector('.large')!.textContent).toContain('words c');
});

test('a form nobody typed in makes way for a picked clip, and typed words stay', async () => {
  vi.spyOn(fakeBrowser.runtime, 'sendMessage').mockImplementation(async () => ({ ok: true, value: { title: '', fields: [] } }) as never);
  await show([old('a'), old('b'), old('c')]);
  await click('Show this clip: words a');
  await click('Title');
  await click('Show this clip: words b');
  expect(root.querySelector('form')).toBeNull();
  expect(root.querySelector('.large')!.textContent).toContain('words b');

  await click('Title');
  const input = root.querySelector('input')!;
  await act(async () => {
    input.value = 'Mine';
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await click('Show this clip: words c');
  expect(root.querySelector('input')!.value).toBe('Mine');
});

test('a clip missing from Leafen says so, and can only be opened in the Trash or cleared', async () => {
  await show([old('a', { missing: 'trash', page: { open: 'x' } }), old('b', { missing: 'gone', page: { open: 'y' } }), old('c', { missing: 'gone' })]);
  expect([...root.querySelectorAll('.small-foot')].map((foot) => foot.textContent).sort()).toEqual(["In Leafen's Trash", 'No longer in Leafen', 'No longer on the page']);
  await click('Show this clip: words a');
  expect(onOpened).toHaveBeenCalledWith('a');
  expect([...root.querySelectorAll('.acts button')].map((each) => each.textContent)).toEqual(['Open', 'Clear from shelf']);
  await click('Close this clip');
  await click('Show this clip: words b');
  expect([...root.querySelectorAll('.acts button')].map((each) => each.textContent)).toEqual(['Clear from shelf']);
  await click('Clear from shelf');
  expect(onDiscard).toHaveBeenCalledWith('b');
  expect(onUndo).not.toHaveBeenCalled();
});

test('a failed clip is discarded only after a second yes', async () => {
  await show([old('a', { status: 'failed', problem: 'No answer.', blocks: undefined })]);
  await click('Discard');
  expect(onDiscard).not.toHaveBeenCalled();
  expect(root.querySelector('.why')!.textContent).toContain('only copy');
  await click('Discard');
  expect(onDiscard).toHaveBeenCalledExactlyOnceWith('a');
});
