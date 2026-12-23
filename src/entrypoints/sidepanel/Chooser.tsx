import { useEffect, useRef, useState } from 'preact/hooks';
import type { Account, Place, Tile } from '@/lib/view';
import { problemText, send } from '@/ui/bridge';
import { Icon } from '@/ui/icons';
import { daysAgo, hostOf } from '@/ui/words';
import { NewPage } from './NewPage';
import { NAMELESS, Picture, usePreview } from './previews';

const TYPING_PAUSE = 200;

interface Props {
  workspaces: Account['workspaces'];
  place: Place | null;
  tiles: Tile[];
  notice: string;
  /** Missing on the first visit, when there is nothing to go back to. */
  onClose?: (() => void) | undefined;
  onChosen(): void;
}

interface Found {
  query: string;
  workspaceId: string | null;
  places: Place[];
}

export function Chooser({ workspaces, place, tiles, notice, onClose, onChosen }: Props) {
  const [query, setQuery] = useState('');
  const [workspaceId, setWorkspaceId] = useState<string | null>(null);
  const [found, setFound] = useState<Found | null>(null);
  const [active, setActive] = useState(-1);
  const [problem, setProblem] = useState('');
  const [round, setRound] = useState(0);
  const [picked, setPicked] = useState('');
  const [draft, setDraft] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const search = useRef<HTMLInputElement>(null);

  const asked = query.trim();
  const several = workspaces.length > 1;
  const busy = picked !== '' || creating;
  const answered = found?.query === asked && found.workspaceId === workspaceId;
  const places = found?.places ?? [];
  // Until the answer is in, Enter must not pick something from the old list.
  const current = answered ? active : -1;

  const clipsOn = ({ pageId }: Place) => tiles.filter((tile) => tile.place.pageId === pageId && isKept(tile));
  // Stays open until another page with clips is reached, so passing a page without any moves nothing.
  const opened = useRef('');
  const reached = places[current];
  if (reached && clipsOn(reached).length > 0) opened.current = reached.pageId;

  useEffect(() => {
    let live = true;
    setProblem('');
    const timer = setTimeout(
      () =>
        send<'places'>({ type: 'places', query: asked, workspaceId }).then(
          (next) => {
            if (!live) return;
            setFound({ query: asked, workspaceId, places: next });
            setActive(asked && next.length > 0 ? 0 : -1);
          },
          (error: unknown) => {
            if (!live) return;
            setFound(null);
            setProblem(problemText(error));
          },
        ),
      asked ? TYPING_PAUSE : 0,
    );
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [asked, workspaceId, round]);

  useEffect(() => search.current?.focus(), []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.isComposing || busy) return;
      if (query) setQuery('');
      else onClose?.();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [query, busy, onClose]);

  async function choose(next: Place) {
    if (busy) return;
    setPicked(next.pageId);
    setProblem('');
    try {
      await send({ type: 'set-place', place: next });
      onChosen();
    } catch (error) {
      setProblem(problemText(error));
      setPicked('');
    }
  }

  function onSearchKey(event: KeyboardEvent) {
    if (event.isComposing) return;
    const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    if (step) {
      event.preventDefault();
      if (!answered || places.length === 0) return;
      const from = current < 0 && step < 0 ? 0 : current;
      const next = (from + step + places.length) % places.length;
      setActive(next);
      requestAnimationFrame(() => document.getElementById(`place-${next}`)?.scrollIntoView({ block: 'nearest' }));
    } else if (event.key === 'Enter') {
      const target = places[current];
      if (target) void choose(target);
    }
  }

  const heading = found?.query ? 'Results' : 'Recent';

  return (
    <main class="chooser">
      <header>
        <h1>Save to</h1>
        {onClose && (
          <button class="icon-button" onClick={onClose} disabled={busy} aria-label="Close" title="Close">
            <Icon name="close" />
          </button>
        )}
      </header>
      {!place && <p class="chooser-hint">Pick the page your clips go to. You can change it any time.</p>}
      <div class="search">
        <Icon name={found && !answered ? 'busy' : 'search'} />
        <input
          ref={search}
          value={query}
          onInput={(event) => setQuery(event.currentTarget.value)}
          onKeyDown={onSearchKey}
          placeholder={several ? 'Search pages' : `Search ${workspaces[0]?.name ?? 'pages'}`}
          aria-label="Search pages"
          autocomplete="off"
          spellcheck={false}
          role="combobox"
          aria-autocomplete="list"
          aria-expanded={places.length > 0}
          aria-controls={places.length > 0 ? 'places' : undefined}
          aria-activedescendant={current >= 0 ? `place-${current}` : undefined}
        />
      </div>
      {several && (
        <div class="filters" role="group" aria-label="Workspace">
          {[{ id: null, name: 'All' }, ...workspaces].map(({ id, name }) => (
            <button key={id} aria-pressed={id === workspaceId} title={name} onMouseDown={keepFocus} onClick={() => setWorkspaceId(id)}>
              {name}
            </button>
          ))}
        </div>
      )}
      <p class="notice" role="alert">
        {problem || notice}
      </p>
      <p class="sr-only" role="status">
        {found && answered && asked && `${places.length || 'No'} ${places.length === 1 ? 'result' : 'results'}`}
      </p>
      <div class="found" aria-busy={!answered && !problem}>
        {!found && !problem && <Skeleton />}
        {!found && problem && (
          <div class="nothing">
            <button class="raised" onClick={() => setRound(round + 1)}>
              Try again
            </button>
          </div>
        )}
        {found && places.length === 0 && (
          <div class="nothing">
            {found.query ? (
              <>
                <p>Nothing found for “{found.query}”.</p>
                {draft === null && (
                  <button class="raised" onClick={() => setDraft(found.query)} disabled={busy}>
                    <span>Make a page called “{found.query}”</span>
                  </button>
                )}
              </>
            ) : (
              <p>No recent pages here. Search for one, or make a new page.</p>
            )}
          </div>
        )}
        {places.length > 0 && (
          <>
            <h2>{heading}</h2>
            <ul id="places" role="listbox" aria-label={heading}>
              {places.map((item, index) => {
                const here = item.pageId === place?.pageId;
                return (
                  <li
                    key={item.pageId}
                    id={`place-${index}`}
                    class="row"
                    role="option"
                    aria-selected={index === current}
                    aria-disabled={busy}
                    title={[...(item.path ?? []), item.title].join(' > ')}
                    onMouseDown={keepFocus}
                    onPointerMove={() => setActive(index)}
                    onClick={() => choose(item)}
                  >
                    <span class="row-names">
                      <b>{item.title}</b>
                      <small>{detail(item, several)}</small>
                    </span>
                    {here && <span class="sr-only">Saving here now</span>}
                    {picked === item.pageId ? <Icon name="busy" /> : here && <Icon name="check" />}
                    {opened.current === item.pageId && <Peek clips={clipsOn(item)} />}
                  </li>
                );
              })}
            </ul>
          </>
        )}
      </div>
      <NewPage
        several={several}
        draft={draft}
        onDraft={setDraft}
        suggestion={asked}
        blocked={picked !== ''}
        creating={creating}
        onCreating={setCreating}
        onCreated={onChosen}
      />
    </main>
  );
}

/** Clicking the list or a filter leaves the arrow keys working in the search field. */
function keepFocus(event: MouseEvent) {
  event.preventDefault();
}

export function detail(item: Place, several: boolean): string {
  const above = [...(several ? [item.workspaceName] : []), ...(item.path ?? [])];
  if (above.length === 0) return item.kind === 'database' ? 'Database, each clip becomes a row' : 'Page';
  // The two ends say the most when it is deep.
  const shown = above.length > 2 ? [above[0], '...', above.at(-1)] : above;
  return `${[...shown, item.title].join(' > ')}${item.kind === 'database' ? ' (database)' : ''}`;
}

const isKept = ({ status, missing }: Tile) => status === 'saved' && !missing;

/** The last clip kept on a page, so the page is recognised. */
function Peek({ clips }: { clips: Tile[] }) {
  const [last] = clips;
  const pictured = clips.find((tile) => tile.picture);
  if (!last) return null;
  return (
    <div class="peek" aria-hidden="true">
      <span>
        <q>{last.title || last.text || NAMELESS}</q>
        <small>{[last.source && hostOf(last.source.url), daysAgo(last.savedAt)].filter(Boolean).join(', ')}</small>
      </span>
      {pictured && <PeekPicture tile={pictured} />}
    </div>
  );
}

function PeekPicture({ tile }: { tile: Tile }) {
  const preview = usePreview(tile);
  return preview === null ? null : <Picture tile={tile} preview={preview} />;
}

function Skeleton() {
  return (
    <div class="skeleton" role="status">
      <span class="sr-only">Looking for your pages</span>
      {[1, 2, 3, 4, 5].map((row) => (
        <div key={row}>
          <i />
          <i />
        </div>
      ))}
    </div>
  );
}
