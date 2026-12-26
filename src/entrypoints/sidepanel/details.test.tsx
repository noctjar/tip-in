// @vitest-environment happy-dom
import { render } from 'preact';
import { act } from 'preact/test-utils';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { browser } from 'wxt/browser';
import type { Details, Place, Reply, Request, Tile } from '@/lib/view';
import { Shelf } from './Shelf';

const page: Place = { workspaceId: 'w', workspaceName: 'W', pageId: 'p', title: 'Prints' };
const list: Place = { ...page, pageId: 'd', title: 'Reading list', kind: 'database' };
const pick = (...names: string[]) => names.map((name) => ({ id: name, name }));
const row: Details = {
  title: 'Words',
  fields: [
    { id: 'notes', name: 'Notes', type: 'text', value: null },
    { id: 'pages', name: 'Pages', type: 'number', value: null },
    { id: 'due', name: 'Due', type: 'date', value: null },
    { id: 'topic', name: 'Topic', type: 'multi_select', value: ['Botany'], options: pick('Botany', 'Books') },
    { id: 'status', name: 'Status', type: 'status', value: 'To read', options: pick('To read', 'Done') },
    { id: 'shelf', name: 'Shelf', type: 'select', value: null, options: pick(...'abcdefghij') },
  ],
};
const tile = (id: string, more: Partial<Tile> = {}): Tile => ({
  id, place: list, text: `words ${id}`, source: null, savedAt: Date.now(), blocks: 2, status: 'saved', ...more,
});

let root: HTMLElement;
let sent: Request[];
let details: Details;
let saveReply: Reply<null>;

const wait = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
const all = (selector: string) => [...root.querySelectorAll<HTMLElement>(selector)];
const large = () => root.querySelector('.large');
const form = () => root.querySelector('form');
const button = (text: string) => all('button').find((item) => item.textContent?.trim() === text)!;
const input = (text: string) => {
  const label = all('label').find((item) => item.textContent === text)!;
  return (label.querySelector('input') ?? label.parentElement!.querySelector('input'))!;
};
const chip = (label: string) => all('.chip').find((item) => item.textContent === label)!.querySelector('input')!;
const click = async (item: HTMLElement) => {
  await act(async () => item.click());
  await wait(20);
};
const type = (target: HTMLInputElement, text: string) =>
  act(async () => {
    target.value = text;
    target.dispatchEvent(new Event('input', { bubbles: true }));
  });
const saves = () => sent.filter((request) => request.type === 'save-details');

async function show(tiles: Tile[], { asking = [] as string[], place = list, dropping = false } = {}) {
  await act(async () =>
    render(
      <Shelf place={place} tiles={tiles} asking={asking} dropping={dropping} onRetry={() => {}} onUndo={async () => true} onDiscard={async () => true} onOpened={() => {}} />,
      root,
    ),
  );
  await wait(20);
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('matchMedia', () => ({ matches: true }));
  root = document.body.appendChild(document.createElement('div'));
  sent = [];
  details = row;
  saveReply = { ok: true, value: null };
  vi.spyOn(browser.runtime, 'sendMessage').mockImplementation((async (request: Request) => {
    sent.push(request);
    if (request.type === 'details') return { ok: true, value: details };
    return request.type === 'save-details' ? saveReply : { ok: true, value: null };
  }) as never);
});
afterEach(() => {
  act(() => render(null, root));
  root.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

test('sends only what changed, with numbers as numbers', async () => {
  await show([tile('a')]);
  await click(button('Details'));
  expect(document.activeElement).toBe(input('Title'));
  expect(all('.fields [data-field]').map((item) => item.querySelector('label, legend')!.textContent)).toEqual(['Topic', 'Status', 'Notes']);
  await click(button('Show 3 more: Pages, Due, Shelf'));
  expect(document.activeElement).toBe(input('Pages'));

  await type(input('Pages'), '1.50');
  await type(input('Notes'), 'x');
  await type(input('Notes'), '');
  await click(chip('Books'));
  await click(chip('Botany'));
  await click(chip('To read'));
  expect(chip('To read').checked).toBe(false);
  await click(button('Save details'));
  expect(saves()).toEqual([
    { type: 'save-details', id: 'a', was: 'Words', title: 'Words', values: { topic: ['Books'], status: null, pages: 1.5 } },
  ]);
  expect(form()).toBeNull();
  expect(root.querySelector('[role=status]')!.textContent).toBe('Details saved in Reading list');
});

test('nothing changed means nothing is sent', async () => {
  await show([tile('a')]);
  await click(button('Details'));
  await click(button('Save details'));
  expect(form()).toBeNull();
  expect(saves()).toEqual([]);
});

test('a long list of options opens on demand', async () => {
  await show([tile('a')]);
  await click(button('Details'));
  await click(button('Show 3 more: Pages, Due, Shelf'));
  expect(all('.chip').map((item) => item.textContent)).not.toContain('f');
  await click(button('Show all 10'));
  expect(document.activeElement).toBe(chip('f'));
});

test('a failed save keeps the words and says why', async () => {
  details = { title: '', fields: [] };
  await show([tile('a', { place: page })], { place: page });
  await click(button('Title'));
  await type(input('Title for this clip'), 'A name');
  saveReply = { ok: false, problem: 'Leafen did not answer.', signedOut: false };
  await click(button('Add title'));
  expect(input('Title for this clip').value).toBe('A name');
  expect(root.querySelector('form [role=alert]')!.textContent).toBe('Leafen did not answer.');
  expect(button('Add title').hasAttribute('disabled')).toBe(false);
});

test('Escape closes the form, and ten seconds start again', async () => {
  await show([tile('a')]);
  await click(button('Details'));
  await wait(30_000);
  expect(form()).not.toBeNull();
  await act(async () => void input('Title').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
  await wait(9_000);
  expect(form()).toBeNull();
  expect(large()).not.toBeNull();
  await act(async () => (document.activeElement as HTMLElement).blur());
  await wait(2_000);
  expect(large()).toBeNull();
});

test('opens by itself once for a new save, and not for old ones', async () => {
  const asking = ['d'];
  const old = tile('old', { savedAt: Date.now() - 60_000 });
  await show([old], { asking });
  expect(form()).toBeNull();
  await show([tile('a', { status: 'saving', blocks: undefined }), old], { asking });
  expect(form()).toBeNull();
  await show([tile('a'), old], { asking });
  expect(form()).not.toBeNull();
  await click(button('Cancel'));
  await show([tile('a'), old], { asking });
  expect(form()).toBeNull();
});

test('asking from now on does not open the clip it was ticked on again', async () => {
  await show([tile('a')]);
  await click(button('Details'));
  await click(input('Ask every time for Reading list'));
  expect(sent.at(-1)).toEqual({ type: 'set-asking', pageId: 'd', asking: true });
  await show([tile('a')], { asking: ['d'] });
  await click(button('Cancel'));
  expect(form()).toBeNull();
});

test('a second clip waits below while a form is open, then has its turn', async () => {
  const asking = ['d'];
  await show([tile('a')], { asking });
  await type(input('Title'), 'Half typed');
  const typed = input('Title');
  await show([tile('b'), tile('a')], { asking });
  expect(input('Title')).toBe(typed);
  expect(typed.value).toBe('Half typed');
  expect(all('.small').map((item) => item.textContent)).toEqual(['words b']);

  // Dropping something hides the form but does not lose it.
  await show([tile('b'), tile('a')], { asking, dropping: true });
  await show([tile('b'), tile('a')], { asking });
  expect(input('Title')).toBe(typed);

  await click(button('Save details'));
  expect(saves()[0]).toMatchObject({ id: 'a', title: 'Half typed', values: {} });
  expect(form()).not.toBeNull();
  expect(root.querySelector('.quoted')!.textContent).toBe('words b');
});

test('the saved title and facts show on the tile', async () => {
  await show([tile('a', { title: 'Named', facts: [{ name: 'Topic', value: 'Books' }] })]);
  expect(root.querySelector('.large h2')!.textContent).toBe('Named');
  expect(root.querySelector('.large .state')!.textContent).toBe('Details saved in Reading list');
  expect(root.querySelector('.facts')!.textContent).toBe('TopicBooks');
  await wait(11_000);
  expect(root.querySelector('.small .words')!.textContent).toBe('Named');
});

const later = async () => {
  await wait(1500);
  await act(async () => void window.dispatchEvent(new Event('focus')));
  await wait(20);
};

test('a column made in Leafen shows up in the open form, and nothing typed is lost', async () => {
  await show([tile('a')]);
  await click(button('Details'));
  await type(input('Notes'), 'Mine');
  details = {
    title: 'Renamed there',
    fields: [
      ...row.fields.filter(({ id }) => id !== 'due').map((field) => (field.id === 'notes' ? { ...field, value: 'Theirs' } : field)),
      { id: 'filed', name: 'Filed?', type: 'checkbox', value: false },
    ],
  };
  await later();
  expect(input('Notes').value).toBe('Mine');
  expect(input('Title').value).toBe('Renamed there');
  await click(input('Filed?'));
  await click(button('Save details'));
  expect(saves()[0]).toMatchObject({ was: 'Renamed there', title: 'Renamed there', values: { notes: 'Mine', filed: true } });
});

test('a title being edited is still compared with the one it started from', async () => {
  await show([tile('a')]);
  await click(button('Details'));
  await type(input('Title'), 'Mine');
  details = { ...row, title: 'Theirs' };
  await later();
  await click(button('Save details'));
  expect(saves()[0]).toMatchObject({ was: 'Words', title: 'Mine' });
});

test('a form nobody typed in makes way for the next clip', async () => {
  const asking = ['d'];
  await show([tile('a')], { asking });
  await show([tile('b'), tile('a')], { asking });
  await wait(50);
  expect(form()).not.toBeNull();
  expect(sent.filter((request) => request.type === 'details').at(-1)).toEqual({ type: 'details', id: 'b' });
  expect(all('.small').map((item) => item.textContent)).toEqual(['words a']);
});
