import { useEffect, useRef, useState } from 'preact/hooks';
import { browser } from 'wxt/browser';
import { keepOriginal } from '@/lib/pictures';
import { Problem } from '@/lib/problem';
import type { Account, View } from '@/lib/view';
import { problemText, send, useView } from '@/ui/bridge';
import { Icon, Mark } from '@/ui/icons';
import { Chooser } from './Chooser';
import { type Dropped, useDrop } from './drop';
import { PreviewProvider } from './previews';
import { Shelf } from './Shelf';

function openSetup() {
  void browser.tabs.create({ url: browser.runtime.getURL('/setup.html') });
}

async function thisWindow(): Promise<number> {
  const { id } = await browser.windows.getCurrent();
  if (id === undefined) throw new Error('The panel has no window');
  return id;
}

export function Panel() {
  const view = useView();
  if (!view) return null;
  if (!view.account) return <Welcome />;
  return <Connected view={view} account={view.account} />;
}

function Welcome() {
  return (
    <main class="welcome">
      <Mark size={44} />
      <h1>Save what you read to your own Leafen.</h1>
      <button class="primary" onClick={openSetup}>
        Connect to Leafen
      </button>
    </main>
  );
}

async function saveDropped(dropped: Dropped) {
  const windowId = await thisWindow();
  if (dropped.kind === 'text') {
    const { blocks } = dropped;
    if (blocks.length > 0) await send({ type: 'save-drop', windowId, clip: { blocks, source: null } });
    else throw new Problem('There was no text or picture in what you dropped. Drag a picture, or select some text and drag that.');
    return;
  }
  const { alt } = dropped;
  if (dropped.kind === 'link') {
    await send({ type: 'save-picture', windowId, alt, url: dropped.url });
    return;
  }
  const { files, leftOut } = dropped;
  const said = leftOut ? [leftOut] : [];
  const failures: unknown[] = [];
  // One at a time, so they land in the order they were dropped.
  for (const file of files) {
    try {
      await send({ type: 'save-picture', windowId, alt, picture: await keepOriginal(file) });
    } catch (error) {
      failures.push(error);
    }
  }
  if (failures.length > 0) {
    const why = problemText(failures[0]);
    said.unshift(files.length > 1 ? `${failures.length} of ${files.length} pictures could not be saved. ${why}` : why);
  }
  if (said.length > 0) throw new Problem(said.join(' '));
}

const CHECK_APART = 10_000;

/** Never says anything: a server that is off is no news until the person asks it for something. */
const check = (id?: string) =>
  send({ type: 'check', id }).catch((error: unknown) => {
    // An ended connection already shows as the Connect screen.
    if (!(error instanceof Problem && error.signedOut)) console.warn('Could not check on saved clips', error);
  });

/** Looks when the panel opens, the page changes, or the person comes back to it. Never on a timer. */
function useChecks(pageId: string | undefined) {
  useEffect(() => {
    if (!pageId) return;
    let last = 0;
    const look = () => {
      if (document.visibilityState !== 'visible' || Date.now() - last < CHECK_APART) return;
      last = Date.now();
      void check();
    };
    look();
    window.addEventListener('focus', look);
    document.addEventListener('visibilitychange', look);
    return () => {
      window.removeEventListener('focus', look);
      document.removeEventListener('visibilitychange', look);
    };
  }, [pageId]);
}

/** The shortcut may have opened this panel, so its notice can be a moment old. */
const NOTICE_LIFE = 5_000;

function Connected({ view: { place, tiles, notice, asking, pagesGo, placeMissing }, account }: { view: View; account: Account }) {
  const [choosing, setChoosing] = useState(false);
  const [busy, setBusy] = useState<'save-page' | 'save-selection' | null>(null);
  const [problem, setProblem] = useState('');
  const placeButton = useRef<HTMLButtonElement>(null);
  const cameBack = useRef(false);
  const saidAt = useRef(0);

  function say(text: string, at = Date.now()) {
    saidAt.current = at;
    setProblem(text);
  }

  useEffect(() => {
    if (notice && Date.now() - notice.at < NOTICE_LIFE) say(notice.text, notice.at);
  }, [notice?.at]);
  // A save that worked answers whatever was said before it.
  useEffect(() => {
    if (tiles[0] && tiles[0].savedAt > saidAt.current) setProblem('');
  }, [tiles[0]?.id]);

  async function attempt(work: () => Promise<unknown>): Promise<boolean> {
    say('');
    try {
      await work();
      return true;
    } catch (error) {
      say(problemText(error));
      return false;
    }
  }

  useChecks(place?.pageId);

  const dropping = useDrop(place !== null, (dropped) => {
    setChoosing(false);
    void attempt(() => saveDropped(dropped));
  });

  const showChooser = !place || (choosing && !dropping);
  useEffect(() => {
    if (!showChooser && cameBack.current) placeButton.current?.focus();
    cameBack.current = showChooser;
  }, [showChooser]);

  const chooser = showChooser && (
    <Chooser
      workspaces={account.workspaces}
      place={place}
      tiles={tiles}
      notice={problem}
      onClose={place ? () => setChoosing(false) : undefined}
      onChosen={() => setChoosing(false)}
    />
  );
  if (!place) return <PreviewProvider tiles={tiles}>{chooser}</PreviewProvider>;

  async function save(type: 'save-page' | 'save-selection') {
    setBusy(type);
    await attempt(async () => send({ type, windowId: await thisWindow() }));
    setBusy(null);
  }
  const goTo = pagesGo === 'own' ? 'end' : 'own';

  return (
    <PreviewProvider tiles={tiles}>
      {chooser}
      {/* Stays in place behind the chooser, as details may be half typed. */}
      <div class={showChooser ? 'panel aside' : 'panel'}>
        <header class="head">
          <div class="head-names">
            <h1>
              <button
                ref={placeButton}
                class="place"
                onClick={() => setChoosing(true)}
                aria-label={`Saving to ${place.title}. Change page`}
                title={place.title}
              >
                <span>{place.title}</span>
                <Icon name="chevron" />
              </button>
            </h1>
            <p>{place.workspaceName}</p>
          </div>
          <button class="icon-button" onClick={openSetup} aria-label="Settings" title="Settings">
            <Icon name="settings" />
          </button>
        </header>
        <Shelf
          place={place}
          tiles={tiles}
          asking={asking}
          dropping={dropping}
          onRetry={(id) => attempt(() => send({ type: 'retry', id }))}
          onUndo={(id) => attempt(() => send({ type: 'undo', id }))}
          onDiscard={(id) => attempt(() => send({ type: 'discard', id }))}
          onOpened={(id) => void check(id)}
        />
        <footer class="foot">
          <p class="notice" role="alert">
            {problem}
          </p>
          {placeMissing?.pageId === place.pageId && (
            <p class="lost" role="status">
              {placeMissing.how === 'trash' ? `${place.title} is in Leafen's Trash.` : `${place.title} is no longer in Leafen, or you lost access to it.`}{' '}
              <button onClick={() => setChoosing(true)}>Choose another page</button>
            </p>
          )}
          <div class="saves">
            <button class="primary" onClick={() => save('save-page')} disabled={busy !== null || dropping}>
              {busy === 'save-page' ? 'Saving' : 'Save page'}
            </button>
            <button class="raised" onClick={() => save('save-selection')} disabled={busy !== null || dropping}>
              {busy === 'save-selection' ? 'Saving' : 'Save selection'}
            </button>
          </div>
          {place.kind !== 'database' && (
            <p class="where">
              {pagesGo === 'own' ? 'Each page you save gets its own page here. ' : 'Pages you save are added to the end. '}
              <button onClick={() => attempt(() => send({ type: 'set-pages-go', to: goTo }))}>
                {goTo === 'end' ? 'Add to the end instead' : 'Give each its own page'}
              </button>
            </p>
          )}
        </footer>
      </div>
    </PreviewProvider>
  );
}
