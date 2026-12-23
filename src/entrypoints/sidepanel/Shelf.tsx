import type { Ref } from 'preact';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { browser } from 'wxt/browser';
import type { Place, Tile } from '@/lib/view';
import { Icon } from '@/ui/icons';
import { hostOf, SHORTCUT } from '@/ui/words';
import { columns } from './columns';
import { DetailsForm } from './DetailsForm';
import { NAMELESS, Picture, usePreview } from './previews';
import { glide, LARGE_FOR, useLanding } from './use-landing';

interface Props {
  place: Place;
  tiles: Tile[];
  /** Databases, by page id, whose details open by themselves after a save. */
  asking: string[];
  dropping: boolean;
  onRetry(id: string): void;
  /** False when it failed. The panel says why. */
  onUndo(id: string): Promise<boolean>;
  onDiscard(id: string): Promise<boolean>;
  /** The person opened an older clip. */
  onOpened(id: string): void;
}

async function openPage({ place, page }: Tile) {
  const { account } = await browser.storage.local.get<{ account?: { origin: string } }>('account');
  if (account) await browser.tabs.create({ url: `${account.origin}/p/${encodeURIComponent(page?.open ?? place.pageId)}` });
}

const HEADLINE = { saving: 'Saving to', saved: 'Saved to', failed: 'Not saved to' };
const STATUS_ICON = { saving: 'busy', saved: 'check', failed: 'alert' } as const;

const headline = ({ status, title, facts, missing, waiting }: Tile) =>
  missing ? 'Was saved to' : waiting ? 'Waiting to save to' : status === 'saved' && (title !== undefined || facts) ? 'Details saved in' : HEADLINE[status];

/** Opens each newly saved clip's details once, after any that are open already. */
function useAsking(tiles: Tile[], asking: string[], busy: boolean, open: (id: string) => void) {
  const known = useRef<Set<string> | null>(null);
  const waiting = useRef<string[]>([]);
  // The shortcut may have opened this panel, so a new clip can be a moment old.
  known.current ??= new Set(
    tiles.filter((tile) => tile.status === 'saved' && Date.now() - tile.savedAt >= LARGE_FOR).map(({ id }) => id),
  );
  useEffect(() => {
    for (const tile of tiles.toReversed()) {
      if (tile.status !== 'saved' || known.current?.has(tile.id)) continue;
      known.current?.add(tile.id);
      if (tile.blocks && asking.includes(tile.place.pageId)) waiting.current.push(tile.id);
    }
    if (busy) return;
    waiting.current = waiting.current.filter((id) => tiles.some((tile) => tile.id === id));
    const next = waiting.current.shift();
    if (next) open(next);
  }, [tiles, busy]);
}

export function Shelf({ place, tiles, asking, dropping, onRetry, onUndo, onDiscard, onOpened }: Props) {
  const [form, setForm] = useState<{ id: string; unasked: boolean } | null>(null);
  // Keeps the tile somebody worked on in front of one that arrived meanwhile.
  const [keptId, setKeptId] = useState('');
  // Anything unfinished stays in sight, even after moving to another page.
  const shown = tiles.filter(
    (tile) => tile.place.pageId === place.pageId || tile.status !== 'saved' || tile.id === form?.id,
  );
  const newest = shown[0];
  // An older clip the person opened. It stays large until they close it or something new arrives.
  const [pickedId, setPickedId] = useState('');
  const cameFrom = useRef(0);
  const picked = shown.find((tile) => tile.id === pickedId);
  const front = shown.find((tile) => tile.id === keptId) ?? picked ?? newest;
  const isPicked = front !== undefined && front === picked;
  const isOlder = isPicked || front !== newest;
  const editing = front !== undefined && front.id === form?.id;
  const [undoing, setUndoing] = useState('');
  const [news, setNews] = useState<{ text: string; at: number } | null>(null);
  const { isLarge, card, onLeave, shrink } = useLanding(front, front !== undefined && front.id === undoing, editing, isPicked);
  const large = isLarge ? front : undefined;
  const scroller = useRef<HTMLElement>(null);

  const tell = (text: string) => setNews({ text, at: Date.now() });

  function open(id: string, unasked: boolean) {
    setKeptId(id);
    setForm({ id, unasked });
    if (!unasked) tell('Getting the details');
  }
  useAsking(tiles, asking, editing || undoing !== '', (id) => open(id, true));

  useLayoutEffect(() => {
    setPickedId('');
    if (!editing) setKeptId('');
  }, [newest?.id]);

  function pick(id: string) {
    if (!picked) cameFrom.current = scroller.current?.scrollTop ?? 0;
    onOpened(id);
    glide(() => setPickedId(id));
    requestAnimationFrame(() => card.current?.focus({ preventScroll: true }));
  }

  function putBack(id: string) {
    glide(() => {
      setPickedId('');
      setKeptId('');
      shrink();
    });
    requestAnimationFrame(() => {
      scroller.current?.scrollTo(0, cameFrom.current);
      scroller.current?.querySelector<HTMLElement>(`[data-tile="${CSS.escape(id)}"]`)?.focus({ preventScroll: true });
    });
  }

  function close(tile: Tile, saved: boolean) {
    setForm(null);
    if (!saved) setKeptId('');
    tell(saved ? `Details saved in ${tile.place.title}` : '');
    refocus('.edit');
  }

  /** A control that goes away drops the focus. Do not take it from anywhere else. */
  function refocus(target: string) {
    requestAnimationFrame(() => {
      if (document.activeElement !== document.body || card.current?.querySelector('form')) return;
      const next = card.current?.querySelector<HTMLElement>(target);
      if (next) next.focus();
      else scroller.current?.focus({ preventScroll: true });
    });
  }

  useEffect(() => {
    if (large || dropping) scroller.current?.scrollTo(0, 0);
  }, [large?.id, dropping, editing]);

  async function undo(tile: Tile) {
    setUndoing(tile.id);
    const done = await onUndo(tile.id);
    setUndoing((id) => (id === tile.id ? '' : id));
    if (done) tell(`Removed from ${tile.place.title}`);
    refocus('.undo');
  }

  async function discard(tile: Tile) {
    if (await onDiscard(tile.id)) tell('Taken off the shelf');
    refocus('.undo');
  }

  const landed = large && !isPicked && newest;
  const latest = news && !(landed && landed.savedAt > news.at);

  return (
    <main class="shelf" ref={scroller} tabIndex={-1}>
      <p class="sr-only" role="status">
        {latest ? news.text : landed && `${headline(landed)} ${landed.place.title}. ${landed.problem ?? ''}`}
      </p>
      {dropping && (
        <div class="drop">
          <strong>Drop to save</strong>
        </div>
      )}
      {large && (!dropping || editing) && (
        <LargeTile
          key={large.id}
          tile={large}
          onPutBack={isOlder ? () => putBack(large.id) : undefined}
          cardRef={card}
          undoing={large.id === undoing}
          form={editing ? form : null}
          asking={asking.includes(large.place.pageId)}
          aside={dropping}
          wanted={`${newest?.id} ${pickedId}`}
          onEdit={() => open(large.id, false)}
          onClose={(saved) => close(large, saved)}
          onLeave={onLeave}
          onRetry={onRetry}
          onUndo={undo}
          onDiscard={discard}
        />
      )}
      {shown.length === 0 && !dropping && <Lesson />}
      <div class={large || dropping ? 'wall dim' : 'wall'}>
        {columns(large && !dropping ? shown.filter((tile) => tile !== large) : shown).map((column, side) => (
          <div key={side}>
            {column.map((tile) => (
              <SmallTile key={tile.id} tile={tile} place={place} onPick={pick} onRetry={onRetry} />
            ))}
          </div>
        ))}
      </div>
    </main>
  );
}

function Lesson() {
  return (
    <div class="lesson">
      <h2>Select some text on any page.</h2>
      <ul>
        <li>Press {SHORTCUT}</li>
        <li>Or drag it here</li>
        <li>Nothing selected? It saves the whole page</li>
        <li>For a picture, right-click it</li>
      </ul>
    </div>
  );
}

/** Short, for a small tile, and in full. */
function whereabouts({ missing, page, place }: Tile): [string, string] | null {
  if (!missing) return null;
  if (missing === 'trash') return ["In Leafen's Trash", "This is in Leafen's Trash. Restore it there and it comes back here."];
  if (page?.open || place.kind === 'database') return ['No longer in Leafen', 'This is no longer in Leafen, or you lost access to it.'];
  return ['No longer on the page', `This is no longer on ${place.title}. It was deleted or moved in Leafen.`];
}

const dayOf = ({ savedAt, status }: Tile) =>
  `${status === 'failed' ? 'Tried' : 'Saved'} ${new Date(savedAt).toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' })}`;

function removal({ page, place }: Tile): string {
  if (page?.open) return 'Move this page to the Trash in Leafen? You can restore it there.';
  if (place.kind === 'database') return 'Move this row to the Trash in Leafen? You can restore it there.';
  return `Delete this clip from ${place.title}? Tip-In cannot bring it back.`;
}

function LargeTile({
  tile,
  cardRef,
  undoing,
  form,
  asking,
  aside,
  wanted,
  onPutBack,
  onEdit,
  onClose,
  onLeave,
  onRetry,
  onUndo,
  onDiscard,
}: {
  tile: Tile;
  cardRef: Ref<HTMLElement>;
  undoing: boolean;
  form: { unasked: boolean } | null;
  asking: boolean;
  /** Out of sight, but keeping what was typed. */
  aside: boolean;
  /** Names what else asks for this place: the newest clip and the one just picked. */
  wanted: string;
  /** Only for an older clip. */
  onPutBack: (() => void) | undefined;
  onEdit(): void;
  onClose(saved: boolean): void;
  onLeave(): void;
  onRetry(id: string): void;
  onUndo(tile: Tile): void;
  onDiscard(tile: Tile): void;
}) {
  const preview = usePreview(tile);
  const words = tile.text || NAMELESS;
  const title = tile.title || (tile.page && words);
  // A heading at the end of a long page is Leafen's to change, not a title above a clip.
  const [asked, setAsked] = useState(false);
  const where = whereabouts(tile);
  // A page in the Trash still opens, and so does the page a clip was taken off.
  const canOpen = tile.missing === 'trash' || (!tile.page?.open && tile.place.kind !== 'database');
  const hasDetails = tile.blocks && (!tile.page || tile.page.open || tile.place.kind === 'database');
  const keep = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (asked) keep.current?.focus();
  }, [asked]);
  return (
    <article
      ref={cardRef}
      data-page={tile.page && ''}
      class={`large${aside ? ' aside' : ''}${onPutBack ? ' opened' : ''}`}
      style={{ viewTransitionName: aside ? undefined : onPutBack ? `tile-${CSS.escape(tile.id)}` : 'landed' }}
      tabIndex={-1}
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || !onPutBack || form || undoing) return;
        if (asked) setAsked(false);
        else onPutBack();
      }}
      onPointerLeave={onLeave}
      onFocusOut={onLeave}
    >
      {preview !== null && !form && <Picture tile={tile} preview={preview} />}
      <p class="state">
        <Icon name={tile.missing ? 'alert' : tile.waiting ? 'wait' : STATUS_ICON[tile.status]} size={18} />
        <span>
          {headline(tile)} <b>{tile.place.title}</b>
        </span>
        {onPutBack && !form && (
          <button class="put-back" onClick={onPutBack} aria-label="Close this clip" title="Close">
            <Icon name="close" size={16} />
          </button>
        )}
      </p>
      {form ? (
        <DetailsForm tile={tile} asking={asking} unasked={form.unasked} wanted={wanted} onClose={onClose} />
      ) : (
        <>
          {title ? (
            <h2 class={preview !== null || title.length > 150 ? 'long' : undefined}>{title}</h2>
          ) : (
            preview === null && <blockquote class={words.length > 150 ? 'long' : undefined}>{words}</blockquote>
          )}
          {(tile.source || onPutBack) && (
            <p class="source">
              {tile.source && tile.source.title !== title && <span>{tile.source.title}</span>}
              {tile.source && <span>{hostOf(tile.source.url)}</span>}
              {onPutBack && <span>{dayOf(tile)}</span>}
            </p>
          )}
          {tile.facts && tile.facts.length > 0 && (
            <dl class="facts">
              {tile.facts.map(({ name, value }) => (
                <div key={name}>
                  <dt>{name}</dt>
                  <dd>{value}</dd>
                </div>
              ))}
            </dl>
          )}
          {tile.picture === 'screen' && tile.status === 'saved' && (
            <p class="why">Saved as it looked on screen. This site does not share the original.</p>
          )}
          {tile.progress && <p class="why">{tile.progress}</p>}
          {tile.linked && tile.status === 'saved' && (
            <p class="why">
              {tile.linked === 1 ? '1 picture is a link, as it' : `${tile.linked} pictures are links, as they`} could not be copied.
            </p>
          )}
          {tile.status === 'failed' && (
            <p class="why">
              {asked
                ? 'Discard this clip? Tip-In has the only copy. If part of it reached Leafen, delete that part there.'
                : tile.problem}
            </p>
          )}
          {where && <p class="why">{where[1]}</p>}
          {where && (
            <div class="acts">
              {canOpen && (
                <button onClick={() => openPage(tile)}>
                  <Icon name="open" size={16} />
                  Open
                </button>
              )}
              <button class={canOpen ? 'quiet undo' : 'undo'} onClick={() => onDiscard(tile)}>
                Clear from shelf
              </button>
            </div>
          )}
          {tile.status === 'failed' && (
            <div class="acts">
              <button onClick={() => (asked ? onDiscard(tile) : onRetry(tile.id))}>
                <Icon name={asked ? 'trash' : 'retry'} size={16} />
                {asked ? 'Discard' : 'Try again'}
              </button>
              <button class="quiet undo" ref={keep} onClick={() => setAsked(!asked)}>
                {asked ? 'Keep it' : 'Discard'}
              </button>
            </div>
          )}
          {tile.status === 'saved' && !where && asked && (
            <div class="ask" role="group" aria-label="Remove this clip">
              <p>{removal(tile)}</p>
              <div class="acts">
                <button onClick={() => onUndo(tile)} disabled={undoing}>
                  <Icon name={undoing ? 'busy' : 'trash'} size={16} />
                  {undoing ? 'Removing' : 'Remove'}
                </button>
                <button class="quiet undo" ref={keep} onClick={() => setAsked(false)} disabled={undoing}>
                  Keep it
                </button>
              </div>
            </div>
          )}
          {tile.status === 'saved' && !where && !asked && (
            <div class="acts">
              <button onClick={() => openPage(tile)}>
                <Icon name="open" size={16} />
                Open
              </button>
              {hasDetails && (
                <button class="quiet edit" onClick={onEdit} disabled={undoing}>
                  <Icon name="edit" size={16} />
                  {tile.place.kind === 'database' || (tile.picture && !tile.page) ? 'Details' : 'Title'}
                </button>
              )}
              {onPutBack ? (
                <button class="quiet remove" onClick={() => setAsked(true)}>
                  <Icon name="trash" size={16} />
                  Remove
                </button>
              ) : (
                <button class="quiet undo" onClick={() => onUndo(tile)} disabled={undoing}>
                  <Icon name={undoing ? 'busy' : 'undo'} size={16} />
                  {undoing ? 'Undoing' : 'Undo'}
                </button>
              )}
            </div>
          )}
        </>
      )}
    </article>
  );
}

function SmallTile({ tile, place, onPick, onRetry }: {
  tile: Tile;
  place: Place;
  onPick(id: string): void;
  onRetry(id: string): void;
}) {
  const preview = usePreview(tile);
  const words = tile.title || tile.text || NAMELESS;
  const elsewhere = tile.place.pageId !== place.pageId ? ` to ${tile.place.title}` : '';
  return (
    <article class={tile.missing ? 'small missing' : 'small'} style={{ viewTransitionName: `tile-${CSS.escape(tile.id)}` }}>
      {tile.status !== 'saving' && (
        <button class="pick" data-tile={tile.id} onClick={() => onPick(tile.id)} aria-label={`Show this clip: ${words.slice(0, 60)}`} />
      )}
      {preview !== null && <Picture tile={tile} preview={preview} />}
      {(preview === null || tile.title || tile.page) && <p class="words">{words}</p>}
      {tile.status === 'failed' && (
        <p class="why">
          {tile.waiting ? `Waiting to save${elsewhere}` : `Not saved${elsewhere}`}. {tile.problem}
        </p>
      )}
      <div class="small-foot">
        {tile.status === 'saved' && (
          <>
            <span>{whereabouts(tile)?.[0] ?? (tile.source && hostOf(tile.source.url))}</span>
            {!tile.missing && <button onClick={() => openPage(tile)} aria-label={`Open the page with: ${words.slice(0, 60)}`} title="Open">
              <Icon name="open" size={16} />
            </button>}
          </>
        )}
        {tile.status === 'saving' && (
          <span class="state">
            <Icon name="busy" size={16} />
            Saving{elsewhere}
          </span>
        )}
        {tile.status === 'failed' && (
          <button class="again" onClick={() => onRetry(tile.id)}>
            Try again
          </button>
        )}
      </div>
    </article>
  );
}
