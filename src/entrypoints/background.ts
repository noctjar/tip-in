import { type Browser, browser } from 'wxt/browser';
import { defineBackground } from 'wxt/utils/define-background';
import { checkClip, checkPage, checkSource, cleanLine, plainText } from '@/lib/check-clip';
import type { CapturedPage, Clip, Source } from '@/lib/clip';
import { connect, disconnect, endLoose } from '@/lib/connecting';
import { findPictureInPage, readPictureInPage } from '@/lib/in-page';
import { createClient, ownPageOf } from '@/lib/leafen/client';
import { keptTo } from '@/lib/leafen/request';
import { clipOf, countLinked, readPictures } from '@/lib/page-clip';
import { bytesOf, checkPicture, crop, MAX_PICTURE, previewOf } from '@/lib/picture';
import { keepOriginal, keepPreview, readOriginal } from '@/lib/pictures';
import { Problem, Unreachable } from '@/lib/problem';
import { resume, sendsUnasked, watchWaiting } from '@/lib/resume';
import * as shelf from '@/lib/shelf';
import { type Connection, lockStorage, readConnection, writeConnection } from '@/lib/vault';
import type { Home, Place, Replies, Reply, Request, Tile } from '@/lib/view';
import { SHORTCUT } from '@/ui/words';

type Tab = Browser.tabs.Tab;

const store = { read: readConnection, write: writeConnection, readPicture: readOriginal };
const leafen = createClient(store);

function sentence(error: unknown): string {
  if (error instanceof Problem) return error.message;
  console.error(error);
  return 'Something went wrong in the extension. Try again.';
}

/** The address bar's word for where a clip came from, not the page's own. */
function sourceOf(tab: Tab | undefined): Source {
  return tab?.url ? { title: tab.title ?? '', url: tab.url } : null;
}

/** Finish adds what takes time, once the tile is showing. It returns null when the tile is gone. */
async function save(clip: Clip, finish?: (tileId: string) => Promise<Clip | null>): Promise<void> {
  const [connection, account, place] = [await readConnection(), await shelf.readAccount(), await shelf.readPlace()];
  if (!place || !account) {
    await shelf.holdClip(clip);
    return;
  }
  const tile: Tile = {
    id: crypto.randomUUID(),
    place,
    text: plainText(clip, 280),
    source: clip.source,
    savedAt: Date.now(),
    status: 'saving',
  };
  const first = clip.page ? clip.blocks.find(({ type }) => type === 'image') : clip.blocks[0];
  if (first?.type === 'image') {
    tile.picture = clip.cropped ? 'screen' : 'original';
    await showPicture(tile.id, first.picture);
  }
  if (clip.page) {
    tile.text = cleanLine(clip.page.title);
    tile.page = clip.page.own && place.kind !== 'database' ? { open: await ownPageOf(tile.id) } : {};
  }
  if (!(await shelf.addTile(tile, clip, account))) {
    await shelf.notify('The connection to Leafen changed, so nothing was saved. Save it again.');
    return;
  }
  const whole = finish ? await finish(tile.id) : clip;
  if (whole) await send(tile, whole, connection);
}

async function send(tile: Tile, clip: Clip, started: Connection | null): Promise<void> {
  const pictures = clip.page ? clip.blocks.filter(({ type }) => type === 'image').length : 0;
  let sent = 0;
  const onSent = () => {
    sent += 1;
    if (pictures > 0) void shelf.describeTile(tile.id, { progress: `Sending pictures, ${sent} of ${pictures}` });
  };
  try {
    const blocks = await createClient(keptTo(store, started)).save(
      tile.place,
      {
        id: tile.id,
        title:
          clip.page?.title ||
          plainText({ ...clip, blocks: clip.blocks.slice(0, 1) }, 80) ||
          clip.source?.title ||
          'Picture',
        savedAt: tile.savedAt,
        blocks: clip.blocks,
        source: clip.source,
        page: clip.page,
      },
      onSent,
    );
    await shelf.settleTile(tile.id, { blocks });
  } catch (error) {
    if (error instanceof Unreachable) {
      const next = sendsUnasked(await shelf.readAccount()) ? 'Tip-In saves this when Leafen is back.' : 'Tip-In tries again when you open this panel.';
      await shelf.settleTile(tile.id, { problem: `Leafen did not answer. ${next}`, waiting: true });
      await watchWaiting();
      return;
    }
    await shelf.settleTile(tile.id, { problem: sentence(error) });
    if (error instanceof Problem && error.signedOut) await shelf.closeAccount(started);
  }
}

async function retry(id: string): Promise<void> {
  const started = await readConnection();
  const [tile, clip] = await Promise.all([shelf.readTile(id), shelf.readClip(id)]);
  if (!tile || !clip) throw new Problem('That clip is no longer here. Save it again from its page.');
  if (await shelf.restartTile(id)) await send(tile, clip, started);
}

async function showPicture(tileId: string, picture: string): Promise<void> {
  const original = await readOriginal(picture);
  const preview = original && (await previewOf(original));
  if (preview) await keepPreview(tileId, preview);
}

/** Saves here from now on, starting with a clip that was waiting for a place. */
async function saveTo(place: Place): Promise<void> {
  await shelf.writePlace(place);
  await saveHeld();
}

async function saveHeld(): Promise<void> {
  const held = await shelf.takeHeldClip();
  if (held) await save(held);
}

async function findPlaces(query: string, workspaceId: string | null): Promise<Place[]> {
  // Asked for each time, so a workspace the person has left does not break the list.
  const workspaces = (await leafen.workspaces()).filter(({ id }) => !workspaceId || id === workspaceId);
  const found = await leafen.places(workspaces, query);
  if (query.trim()) return withPaths(found);
  const recents = (await shelf.readRecents())
    .filter((recent) => workspaces.some(({ id }) => id === recent.workspaceId))
    // Leafen's copy has the current title.
    .map((recent) => found.find(({ pageId }) => pageId === recent.pageId) ?? recent);
  const rest = found.filter(({ pageId }) => !recents.some((recent) => recent.pageId === pageId));
  return withPaths([...recents, ...rest].slice(0, 20));
}

async function withPaths(places: Place[]): Promise<Place[]> {
  try {
    return await leafen.withPaths(places);
  } catch (error) {
    if (!(error instanceof Problem) || error.signedOut) throw error;
    // The list is still useful without them.
    console.warn('Could not read where pages sit', error);
    return places;
  }
}

const sameHome = (a: Home, b: Home) =>
  a.kind === b.kind && a.id === b.id && a.workspaceId === b.workspaceId;

async function findHomes(): Promise<Home[]> {
  const workspaces = await leafen.workspaces();
  const [homes, place, last] = await Promise.all([
    leafen.homes(workspaces),
    shelf.readPlace(),
    shelf.readHome(),
  ]);
  if (place && !place.kind && workspaces.some(({ id }) => id === place.workspaceId)) {
    const { workspaceId, workspaceName, pageId: id, title: name } = place;
    const firstPrivate = homes.findIndex(({ kind }) => kind === 'private');
    homes.splice(firstPrivate < 0 ? homes.length : firstPrivate, 0, {
      workspaceId, workspaceName, kind: 'page', id, name,
    });
  }
  const best = last && homes.find((home) => sameHome(home, last));
  return best ? [best, ...homes.filter((home) => home !== best)] : homes;
}

const FRAMES_WAIT = 1000;

async function readSelection(tab: Tab, frameId?: number): Promise<Clip | null> {
  if (tab.id === undefined) return null;
  const { id: tabId } = tab;
  const look = async (target: Browser.scripting.InjectionTarget) => {
    const results = await browser.scripting.executeScript({
      target,
      files: ['/capture-selection.js'],
      injectImmediately: true,
    });
    return results.find((frame) => frame.result)?.result as object | undefined;
  };
  let found = await look({ tabId, frameIds: [frameId ?? 0] });
  if (!found && !frameId) {
    // Chrome answers once every frame has, and an advertisement may never finish loading.
    const others = look({ tabId, allFrames: true }).catch((error: unknown) => {
      console.warn('Could not read the frames of the page', error);
      return undefined;
    });
    found = await Promise.race([others, new Promise<undefined>((resolve) => setTimeout(resolve, FRAMES_WAIT))]);
  }
  return found ? checkClip({ ...found, source: sourceOf(tab) }) : null;
}

const NO_PAGE = 'Tip-In cannot read this page. Chrome keeps extensions out of its own pages, its store and PDFs.';

async function readPage(tab: Tab): Promise<{ page: CapturedPage; documentId: string }> {
  if (tab.id === undefined) throw new Problem(NO_PAGE);
  const [result] = await browser.scripting.executeScript({
    target: { tabId: tab.id },
    files: ['/capture-page.js'],
  });
  if (!result?.result) throw new Problem('Tip-In found nothing to save on this page. Select the part you want and save that.');
  const page = checkPage(result.result);
  if (!page) throw new Problem('This page is too long to save whole. Select the part you want and save that.');
  return { page, documentId: result.documentId };
}

async function savePage(tab: Tab): Promise<void> {
  const { page, documentId } = await readPage(tab);
  const source = checkSource(sourceOf(tab));
  const own = (await shelf.readPagesGo()) === 'own';
  // Chrome refuses once the tab has moved on, so an address of this page never reaches another site.
  const target = { tabId: tab.id ?? -1, documentIds: [documentId] };
  const read = async (src: string) => {
    try {
      const [answer] = await browser.scripting.executeScript({
        target,
        func: readPictureInPage,
        args: [src, MAX_PICTURE, false],
      });
      const data = answer?.result?.data;
      const picture = data ? await realPicture(bytesOf(data)) : null;
      return picture && { name: await keepOriginal(picture), size: picture.size };
    } catch (error) {
      // The tab was closed or moved on. What is left becomes links.
      console.warn('Could not read a picture of the page', error);
      return null;
    }
  };
  const finish = async (tileId: string) => {
    const names = await readPictures(page, read, (done, of) =>
      shelf.describeTile(tileId, { progress: `Copying pictures, ${done} of ${of}` }),
    );
    const clip = clipOf(page, source, own, names);
    if (!(await shelf.replaceClip(tileId, clip))) return null;
    const linked = countLinked(page, names);
    const first = clip.blocks.find((block) => block.type === 'image');
    if (first) await showPicture(tileId, first.picture);
    await shelf.describeTile(tileId, { ...(first && { picture: 'original' as const }), ...(linked > 0 && { linked }) });
    return clip;
  };
  if ((await shelf.readPlace()) && (await shelf.readAccount())) {
    await save(clipOf(page, source, own), finish);
    return;
  }
  // The tab can be gone by the time a place is chosen, so the pictures are read now.
  await save(clipOf(page, source, own, await readPictures(page, read, async () => {})));
}

const TOO_LARGE = 'That picture is over 25 MB, which is more than Tip-In can save. Make a smaller copy and drop it here.';

/** Null when the bytes are no picture that Chrome can draw. */
async function realPicture(bytes: Uint8Array<ArrayBuffer>): Promise<Blob | null> {
  const picture = checkPicture(bytes);
  if (!picture) return null;
  try {
    await previewOf(picture);
    return picture;
  } catch (error) {
    console.warn('Could not draw the picture', error);
    return null;
  }
}

async function savePicture(tab: Tab, src: string, frameId = 0, dropped?: { alt: string }): Promise<void> {
  if (tab.id === undefined) throw new Problem('Tip-In could not reach that picture. Reload the page, then try again.');
  const target = { tabId: tab.id, frameIds: [frameId] };
  const [read] = await browser.scripting.executeScript({
    target,
    func: readPictureInPage,
    args: [src, MAX_PICTURE, dropped !== undefined],
  });
  const found = read?.result;
  if (found?.tooLarge) throw new Problem(TOO_LARGE);
  const original = found?.data ? await realPicture(bytesOf(found.data)) : null;
  const picture = original ?? (await cropFromScreen(tab, target, src));
  if (!picture) {
    throw new Problem(
      dropped
        ? 'That picture could not be read from the drag. Right-click it instead.'
        : 'This site does not share that picture. Scroll it into view and try again.',
    );
  }
  await save({
    blocks: [{ type: 'image', picture: await keepOriginal(picture), alt: cleanLine(dropped?.alt || found?.alt) }],
    source: checkSource(sourceOf(tab)),
    ...(!original && { cropped: true }),
  });
}

async function cropFromScreen(
  tab: Tab,
  target: { tabId: number; frameIds: number[] },
  src: string,
): Promise<Blob | null> {
  const find = async () => {
    // Someone may have moved to another tab, and that one is not ours to photograph.
    if (!(await browser.tabs.get(target.tabId)).active) return null;
    const [place] = await browser.scripting.executeScript({ target, func: findPictureInPage, args: [src] });
    return place?.result ?? null;
  };
  // The panel sliding open moves the page, so the picture must hold still around the shot.
  for (let attempt = 0; attempt < 4; attempt++) {
    const before = await find();
    if (!before) return null;
    const view = await browser.tabs.captureVisibleTab(tab.windowId, { format: 'png' });
    if (JSON.stringify(await find()) === JSON.stringify(before)) {
      return crop(new Blob([bytesOf(view)]), before.box, before.viewWidth);
    }
    // Chrome allows two shots a second.
    await new Promise((resolve) => setTimeout(resolve, 600));
  }
  return null;
}

async function savePictureFrom(tab: Tab, src: string | undefined, frameId?: number): Promise<void> {
  try {
    if (!src) throw new Problem('That picture has no address to save it from. Drag it into this panel instead.');
    await savePicture(tab, src, frameId);
  } catch (error) {
    if (!(error instanceof Problem)) console.warn('Could not read the picture', error);
    await shelf.notify(error instanceof Problem ? error.message : NO_PAGE);
  }
}

/** For the shortcut and right-click, where only the panel can show a problem. */
async function saveFrom(tab: Tab, frameId?: number, menuText?: string): Promise<void> {
  let clip: Clip | null = null;
  try {
    clip = await readSelection(tab, frameId);
  } catch (error) {
    // Expected on Chrome's own pages, PDFs and frames from other sites.
    console.warn('Could not read the page', error);
  }
  if (!clip && menuText) {
    clip = checkClip({
      blocks: [{ type: 'paragraph', spans: [{ text: menuText }] }],
      source: sourceOf(tab),
    });
  }
  if (clip) await save(clip);
  else if (menuText !== undefined) await shelf.notify('No text was found to save. Select some text and try again.');
  else await savePageFrom(tab);
}

async function savePageFrom(tab: Tab): Promise<void> {
  try {
    await savePage(tab);
  } catch (error) {
    if (!(error instanceof Problem)) console.warn('Could not read the page', error);
    await shelf.notify(error instanceof Problem ? error.message : NO_PAGE);
  }
}

const answers: { [T in Request['type']]: (r: Extract<Request, { type: T }>) => Promise<Replies[T]> } =
  {
    async connect({ origin, key }) {
      const result = await connect(origin, key);
      // Something may have been caught while signed out, with its page still chosen.
      if (await shelf.readPlace()) await saveHeld();
      await resume(retry);
      return result;
    },
    disconnect,

    places: ({ query, workspaceId }) => findPlaces(query, workspaceId),
    homes: findHomes,

    async 'new-page'({ id, title, home }) {
      const place = await leafen.createPage(id, title.slice(0, 200), home);
      await shelf.writeHome(home);
      await saveTo(place);
      return null;
    },

    async 'set-place'({ place }) {
      await leafen.checkPlace(place);
      await saveTo(place);
      return null;
    },

    async 'save-selection'({ windowId }) {
      const [tab] = await browser.tabs.query({ active: true, windowId });
      let clip: Clip | null = null;
      try {
        if (tab) clip = await readSelection(tab);
      } catch (error) {
        console.warn('Could not read the page', error);
        throw new Problem(`This tab is closed to the panel. Press ${SHORTCUT} or right-click the text.`);
      }
      if (!clip) throw new Problem('Select some text on the page first.');
      await save(clip);
      return null;
    },

    async 'save-page'({ windowId }) {
      const [tab] = await browser.tabs.query({ active: true, windowId });
      if (!tab) throw new Problem(NO_PAGE);
      try {
        await savePage(tab);
      } catch (error) {
        if (error instanceof Problem) throw error;
        console.warn('Could not read the page', error);
        throw new Problem(`This tab is closed to the panel. Press ${SHORTCUT} on the page, or right-click it.`);
      }
      return null;
    },

    async 'save-drop'({ windowId, clip: raw }) {
      const [tab] = await browser.tabs.query({ active: true, windowId });
      const clip =
        typeof raw === 'object' && raw ? checkClip({ ...raw, source: sourceOf(tab) }) : null;
      if (!clip) throw new Problem('There was no text in that. Select some text and drag it here.');
      await save(clip);
      return null;
    },

    async 'save-picture'({ windowId, alt, picture, url }) {
      const [tab] = await browser.tabs.query({ active: true, windowId });
      if (picture) {
        const kept = await readOriginal(picture);
        const real = kept && (await realPicture(new Uint8Array(await kept.arrayBuffer())));
        if (!real) throw new Problem('Tip-In can save PNG, JPEG, GIF, WebP, AVIF and SVG pictures. This is none of those.');
        await save({
          blocks: [{ type: 'image', picture: await keepOriginal(real), alt: cleanLine(alt) }],
          source: checkSource(sourceOf(tab)),
        });
        return null;
      }
      if (!tab || !url) throw new Problem('There was no picture in that. Right-click the picture instead.');
      try {
        await savePicture(tab, url, 0, { alt });
      } catch (error) {
        if (error instanceof Problem) throw error;
        console.warn('Could not read the picture', error);
        throw new Problem('This tab is closed to the panel. Right-click the picture instead.');
      }
      return null;
    },

    async retry({ id }) {
      await retry(id);
      // It answered, so the others need not wait for the next look.
      if ((await shelf.readTile(id))?.status === 'saved') await resume(retry);
      return null;
    },

    async undo({ id }) {
      const tile = await savedTile(id);
      if (tile.page?.open) await leafen.trashOwnPage(tile.place, tile.id);
      else await leafen.undo(tile.place, tile.id, tile.blocks, tile.title, tile.pictureMark);
      await shelf.removeTile(id);
      return null;
    },

    async check({ id }) {
      if (!id) await resume(retry);
      const [started, tiles, place] = [await readConnection(), await shelf.readTiles(), await shelf.readPlace()];
      const clips = tiles.filter(
        (tile) => tile.status === 'saved' && tile.blocks && (id ? tile.id === id : tile.place.pageId === place?.pageId),
      );
      const asked = id ? undefined : place?.pageId;
      const { found, page } = await createClient(keptTo(store, started)).standing(clips, asked);
      await shelf.noteStanding(found, asked === undefined ? undefined : page === 'here' ? null : { pageId: asked, how: page });
      return null;
    },

    async discard({ id }) {
      if (!(await shelf.discardTile(id))) throw new Problem('That clip is in Leafen, so it stays here. Use Remove instead.');
      return null;
    },

    async details({ id }) {
      const tile = await savedTile(id);
      if (tile.page?.open) return { title: await leafen.ownPageTitle(tile.id), fields: [] };
      return leafen.details(tile.place, tile.id, tile.title, tile.picture !== undefined && !tile.page);
    },

    async 'save-details'({ id, was, title, values, picture }) {
      const tile = await savedTile(id);
      const next = title.trim();
      if (tile.page?.open) {
        await leafen.renameOwnPage(tile.id, was, next);
        await shelf.describeTile(id, { title: next });
        return null;
      }
      const facts = await leafen.saveDetails(tile.place, tile.id, tile.blocks, {
        was,
        title: next,
        values,
      });
      if (!picture) {
        await shelf.describeTile(id, { title: next, facts });
        return null;
      }
      const { caption, alt, mark } = await leafen.describePicture(tile.place, tile.id, picture);
      await shelf.describeTile(id, {
        title: next,
        facts: caption ? [{ name: 'Caption', value: caption.slice(0, 280) }, ...facts] : facts,
        text: alt.slice(0, 280),
        pictureMark: mark,
      });
      return null;
    },

    async 'set-asking'({ pageId, asking }) {
      await shelf.setAsking(pageId, asking);
      return null;
    },

    async 'set-pages-go'({ to }) {
      await shelf.writePagesGo(to === 'end' ? 'end' : 'own');
      return null;
    },
  };

/** The clip's tile, once Leafen has it. */
async function savedTile(id: string): Promise<Tile & { blocks: number }> {
  const tile = await shelf.readTile(id);
  if (tile?.status !== 'saved' || !tile.blocks) throw new Problem('Tip-In can no longer change that clip. Change it in Leafen.');
  return { ...tile, blocks: tile.blocks };
}

async function answer(request: Request): Promise<Reply<unknown>> {
  let started: Connection | null = null;
  try {
    started = await readConnection();
    const handle = answers[request.type] as (r: Request) => Promise<unknown>;
    return { ok: true, value: await handle(request) };
  } catch (error) {
    const signedOut = error instanceof Problem && error.signedOut;
    if (signedOut) await shelf.closeAccount(started);
    return { ok: false, problem: sentence(error), signedOut };
  }
}

export default defineBackground(() => {
  // A rejection here is left unhandled on purpose, so Chrome reports it.
  void lockStorage();
  void shelf.markInterrupted().then(watchWaiting);
  void endLoose();
  void shelf.dropUnusedPictures();

  const home = new URL(browser.runtime.getURL('/')).origin;
  browser.runtime.onMessage.addListener((request: Request, sender, reply) => {
    // Page scripts share our id but carry the web page's origin.
    if (sender.id !== browser.runtime.id || sender.origin !== home) return;
    if (!Object.hasOwn(answers, request.type)) return;
    void answer(request).then(reply);
    return true;
  });

  browser.alarms.onAlarm.addListener(async () => {
    // Asked again, as the person may have moved to another server since it was set.
    if (sendsUnasked(await shelf.readAccount())) await resume(retry);
    await watchWaiting();
  });

  browser.runtime.onInstalled.addListener(({ reason }) => {
    // An update keeps the old items, and making one twice is an error.
    browser.contextMenus.removeAll(() => {
      browser.contextMenus.create({
        id: 'save-selection',
        title: 'Save selection to Leafen',
        contexts: ['selection'],
      });
      browser.contextMenus.create({
        id: 'save-picture',
        title: 'Save picture to Leafen',
        contexts: ['image'],
      });
      browser.contextMenus.create({
        id: 'save-page',
        title: 'Save page to Leafen',
        contexts: ['page'],
      });
    });
    if (reason === 'install') void browser.tabs.create({ url: browser.runtime.getURL('/setup.html') });
  });

  // Chrome only opens the panel during the click itself, so nothing is awaited first.
  const openPanel = (tab: Tab) => void browser.sidePanel.open({ windowId: tab.windowId });

  browser.action.onClicked.addListener(openPanel);
  browser.commands.onCommand.addListener((_command, tab) => {
    if (!tab) return;
    openPanel(tab);
    void saveFrom(tab);
  });
  browser.contextMenus.onClicked.addListener((info, tab) => {
    if (!tab) return;
    openPanel(tab);
    if (info.menuItemId === 'save-picture') void savePictureFrom(tab, info.srcUrl, info.frameId);
    else if (info.menuItemId === 'save-page') void savePageFrom(tab);
    else void saveFrom(tab, info.frameId, info.selectionText ?? '');
  });
});
