// @vitest-environment happy-dom
import { render } from 'preact';
import { act } from 'preact/test-utils';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { browser } from 'wxt/browser';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import type { Request, Tile } from '@/lib/view';
import { Panel } from './Panel';
import { PreviewProvider } from './previews';
import { Shelf } from './Shelf';

const store = vi.hoisted(() => ({ readPreview: vi.fn(), keepOriginal: vi.fn() }));
vi.mock('@/lib/pictures', () => store);

const place = { workspaceId: 'w', workspaceName: 'W', pageId: 'p', title: 'Prints' };
const tile = (more: Partial<Tile> = {}): Tile => ({
  id: 'a', place, text: 'A fern', picture: 'original', source: null, savedAt: Date.now(), status: 'saved', ...more,
});
const revoke = vi.fn();
let root: HTMLElement;
const settle = () => act(async () => void (await new Promise((done) => setTimeout(done, 20))));
async function show(tiles: Tile[]) {
  await act(async () =>
    render(
      <PreviewProvider tiles={tiles}>
        <Shelf place={place} tiles={tiles} asking={[]} dropping={false} onRetry={() => {}} onUndo={async () => true} onDiscard={async () => true} onOpened={() => {}} />
      </PreviewProvider>,
      root,
    ),
  );
  await settle();
}
const image = () => root.querySelector('img');

beforeEach(() => {
  vi.stubGlobal('matchMedia', () => ({ matches: true }));
  URL.createObjectURL = () => 'blob:preview';
  URL.revokeObjectURL = revoke;
  Image.prototype.decode = async () => {};
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  store.readPreview.mockResolvedValue(new Blob(['x']));
  root = document.body.appendChild(document.createElement('div'));
});
afterEach(() => {
  act(() => render(null, root));
  root.remove();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  fakeBrowser.reset();
});

test('shows the preview and lets go of it with the panel', async () => {
  await show([tile()]);
  expect(image()!.alt).toBe('A fern');
  expect(revoke).not.toHaveBeenCalled();
  await act(async () => render(null, root));
  expect(revoke).toHaveBeenCalledExactlyOnceWith('blob:preview');
});

test('words stand in for a missing preview, which is looked for again when the tile changes', async () => {
  store.readPreview.mockResolvedValue(null);
  await show([tile({ text: '', status: 'saving' })]);
  expect(image()).toBeNull();
  expect(root.querySelector('blockquote')!.textContent).toBe('Saved picture');
  store.readPreview.mockResolvedValue(new Blob(['x']));
  await show([tile({ text: '' })]);
  expect(image()!.alt).toBe('Saved picture');
});

test('a preview that cannot be read or drawn is never a broken picture', async () => {
  Image.prototype.decode = async () => Promise.reject(new Error('broken'));
  await show([tile()]);
  expect(image()).toBeNull();
  expect(revoke).toHaveBeenCalledOnce();
  store.readPreview.mockRejectedValue(new Error('closed'));
  await show([tile({ id: 'b' })]);
  expect(root.querySelector('blockquote')!.textContent).toBe('A fern');
});

test('says when a picture was cropped from the screen', async () => {
  await show([tile({ picture: 'screen' })]);
  expect(root.textContent).toContain('Saved as it looked on screen. This site does not share the original.');
});

test('dropped pictures are stored and sent in order, and the reason for the others stays', async () => {
  await fakeBrowser.storage.local.set({ account: { origin: 'http://localhost', workspaces: [] }, place, tiles: [] });
  vi.spyOn(browser.windows, 'getCurrent').mockResolvedValue({ id: 7 } as never);
  store.keepOriginal.mockImplementation(async (file: File) => `kept-${file.name}`);
  const sent: Request[] = [];
  vi.spyOn(browser.runtime, 'sendMessage').mockImplementation((async (request: Request) => {
    sent.push(request);
    await fakeBrowser.storage.local.set({ tiles: [tile({ id: `t${sent.length}` })] });
    return { ok: true, value: null };
  }) as never);
  await act(async () => render(<Panel />, root));
  await settle();

  const drop = Object.assign(new Event('drop', { bubbles: true, cancelable: true }), {
    dataTransfer: {
      types: ['Files'],
      getData: () => '',
      files: [['1', 'image/png'], ['2', 'application/pdf'], ['3', 'image/png']].map(([name, type]) => new File(['x'], name!, { type: type! })),
    },
  });
  await act(async () => void document.body.dispatchEvent(drop));
  await settle();
  const save = { type: 'save-picture', windowId: 7, alt: '' };
  expect(sent.filter(({ type }) => type !== 'check')).toEqual([{ ...save, picture: 'kept-1' }, { ...save, picture: 'kept-3' }]);
  expect(root.querySelector('.notice')!.textContent).toBe('Files that are not pictures were left out.');
});
