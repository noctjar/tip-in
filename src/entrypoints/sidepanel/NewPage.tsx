import { useEffect, useRef, useState } from 'preact/hooks';
import type { Home } from '@/lib/view';
import { problemText, send } from '@/ui/bridge';
import { Icon } from '@/ui/icons';

interface Props {
  several: boolean;
  /** The title being written, or null while the form is closed. */
  draft: string | null;
  onDraft(title: string | null): void;
  suggestion: string;
  /** Another place is being picked right now. */
  blocked: boolean;
  creating: boolean;
  onCreating(creating: boolean): void;
  onCreated(): void;
}

export function NewPage(props: Props) {
  const { several, draft, onDraft, suggestion, blocked, creating, onCreating, onCreated } = props;
  const [homes, setHomes] = useState<Home[] | null>(null);
  const [home, setHome] = useState<Home | null>(null);
  const [round, setRound] = useState(0);
  const [homesProblem, setHomesProblem] = useState('');
  const [problem, setProblem] = useState('');
  const [changing, setChanging] = useState(false);
  const area = useRef<HTMLElement>(null);
  const lastTry = useRef<{ id: string; title: string; home: Home } | null>(null);

  useEffect(() => {
    let live = true;
    setHomesProblem('');
    send<'homes'>({ type: 'homes' }).then(
      (found) => {
        if (!live) return;
        setHomes(found);
        setHome(found[0] ?? null);
      },
      (error: unknown) => live && setHomesProblem(problemText(error)),
    );
    return () => {
      live = false;
    };
  }, [round]);

  const mode = changing ? 'homes' : draft !== null ? 'title' : 'closed';
  const before = useRef(mode);
  useEffect(() => {
    if (before.current === mode) return;
    const target = {
      homes: 'input:checked',
      title: 'input',
      closed: before.current === 'homes' ? '.change' : '.raised',
    }[mode];
    before.current = mode;
    area.current?.querySelector<HTMLElement>(target)?.focus();
  }, [mode]);

  function close() {
    if (creating) return;
    if (changing) setChanging(false);
    else {
      setProblem('');
      onDraft(null);
    }
  }

  function onKey(event: KeyboardEvent) {
    if (event.key !== 'Escape' || event.isComposing || mode === 'closed') return;
    // Otherwise the chooser would clear its search or close as well.
    event.stopPropagation();
    close();
  }

  const title = draft?.trim() ?? '';

  async function create(event: Event) {
    event.preventDefault();
    if (!title || !home || creating || blocked) return;
    // The page may exist even though the answer was lost. The same id finds it again.
    const last = lastTry.current;
    const id = last?.title === title && last.home === home ? last.id : crypto.randomUUID();
    lastTry.current = { id, title, home };
    setProblem('');
    onCreating(true);
    try {
      await send({ type: 'new-page', id, title, home });
      onCreated();
    } catch (error) {
      setProblem(problemText(error));
    }
    onCreating(false);
  }

  return (
    <section class="new" ref={area} onKeyDown={onKey} aria-label="New page">
      {mode === 'homes' && homes && (
        <>
          <fieldset>
            <legend>Where the new page goes</legend>
            {homes.map((item) => (
              <label key={`${item.workspaceId} ${item.kind} ${item.id}`} class="home">
                <input type="radio" name="home" checked={item === home} onChange={() => setHome(item)} />
                <span class="row-names">
                  <b>{nameOf(item)}</b>
                  <small>{[several && item.workspaceName, whoSees(item)].filter(Boolean).join('. ')}</small>
                </span>
              </label>
            ))}
          </fieldset>
          <button class="raised" onClick={close}>
            Done
          </button>
        </>
      )}
      {mode === 'title' && (
        <form onSubmit={create}>
          <label for="new-title">Title of the new page</label>
          <input
            id="new-title"
            class="title-field"
            value={draft ?? ''}
            onInput={(event) => onDraft(event.currentTarget.value)}
            readOnly={creating}
            autocomplete="off"
          />
          <p class="notice" role="alert">
            {problem}
          </p>
          <div class="new-acts">
            <button class="primary" type="submit" disabled={!title || !home || creating || blocked}>
              {creating ? 'Creating' : 'Create'}
            </button>
            <button class="raised" type="button" onClick={close} disabled={creating}>
              Cancel
            </button>
          </div>
        </form>
      )}
      {mode === 'closed' && (
        <button class="raised" onClick={() => onDraft(suggestion)} disabled={!home || blocked}>
          <Icon name="plus" />
          New page
        </button>
      )}
      {mode !== 'homes' && (
        <p class="where">
          {home && `${goesTo(home, several)} ${whoSees(home)} `}
          {!home && !homesProblem && (homes ? 'You cannot make a new page here. Pick one from the list.' : 'Checking where new pages can go.')}
          {homesProblem && `${homesProblem} `}
          {homesProblem && <button onClick={() => setRound(round + 1)}>Check again</button>}
          {homes && homes.length > 1 && (
            <button class="change" onClick={() => setChanging(true)} disabled={creating} aria-label="Change where the new page goes">
              Change
            </button>
          )}
        </p>
      )}
    </section>
  );
}

function nameOf({ kind, name }: Home): string {
  if (kind === 'teamspace') return `${name} teamspace`;
  return kind === 'page' ? `Inside ${name}` : 'Private';
}

function goesTo({ kind, name, workspaceName }: Home, several: boolean): string {
  const where = several ? ` in ${workspaceName}` : '';
  if (kind === 'teamspace') return `Goes in the ${name} teamspace${where}.`;
  return kind === 'page' ? `Goes inside ${name}${where}.` : `Private${where}.`;
}

function whoSees({ kind, name }: Home): string {
  if (kind === 'teamspace') return 'Its members can see it.';
  return kind === 'page' ? `Anyone who can open ${name} can see it.` : 'Only you can see it.';
}
