import type { ComponentChildren, TargetedInputEvent, TargetedKeyboardEvent } from 'preact';
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { Details, Field, FieldValue, PictureWords, Tile } from '@/lib/view';
import { problemText, send } from '@/ui/bridge';
import { NAMELESS, Picture, usePreview } from './previews';

interface Props {
  tile: Tile;
  asking: boolean;
  /** Opened by a save, not by a press. */
  unasked: boolean;
  /** Changes when another clip arrives or is picked. A form nobody has typed in makes way for it. */
  wanted: string;
  onClose(saved: boolean): void;
}

const FIRST_FIELDS = 3;
const LOOK_AGAIN = 1000;
const MANY_OPTIONS = 8;
const FIRST_OPTIONS = 5;

export function DetailsForm({ tile, asking, unasked, wanted, onClose }: Props) {
  const isRow = tile.place.kind === 'database';
  const preview = usePreview(tile);
  const [details, setDetails] = useState<Details | null>(null);
  const [round, setRound] = useState(0);
  const [title, setTitle] = useState('');
  const [words, setWords] = useState<PictureWords>({ caption: '', alt: '' });
  const [draft, setDraft] = useState<Record<string, FieldValue>>({});
  const [all, setAll] = useState(false);
  const [ask, setAsk] = useState(asking);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState('');
  /** Columns made in Leafen while the form is open. They are never tucked away. */
  const [added, setAdded] = useState<string[]>([]);
  const form = useRef<HTMLFormElement>(null);
  const now = useRef({ details, title, words, draft, saving });
  now.current = { details, title, words, draft, saving };
  const titleInput = useRef<HTMLInputElement>(null);
  const id = useId();

  /** Puts the focus back in the form, but never takes it from elsewhere. */
  function focus(target: HTMLElement | null | undefined) {
    const at = document.activeElement;
    if (at === document.body || form.current?.contains(at)) target?.focus({ preventScroll: true });
  }

  useEffect(() => {
    let live = true;
    setProblem('');
    if (!unasked) focus(form.current);
    send<'details'>({ type: 'details', id: tile.id }).then(
      (found) => {
        if (!live) return;
        // Filled ones first. Set once, so nothing moves while somebody types.
        const fields = found.fields.toSorted((a, b) => Number(isEmpty(a.value)) - Number(isEmpty(b.value)));
        setDetails({ ...found, fields });
        setTitle(found.title);
        if (found.picture) setWords(found.picture);
        setDraft(Object.fromEntries(fields.map((field) => [field.id, field.value])));
      },
      (error: unknown) => live && setProblem(problemText(error)),
    );
    return () => {
      live = false;
    };
  }, [round]);

  useLayoutEffect(() => {
    if (details && (!unasked || document.hasFocus())) focus(titleInput.current);
  }, [details]);

  useEffect(() => setAsk(asking), [asking]);

  /** Brings in what changed in Leafen, and leaves everything typed here alone. */
  async function lookAgain() {
    if (!now.current.details || now.current.saving) return;
    let found: Details;
    try {
      found = await send<'details'>({ type: 'details', id: tile.id });
    } catch (error) {
      // Nobody asked for this look. Saving will say what is wrong.
      console.warn('Could not look for new fields', error);
      return;
    }
    const { details: old, title, words, draft, saving } = now.current;
    if (!old || saving || !form.current) return;
    const kept = old.fields.flatMap(({ id }) => found.fields.find((field) => field.id === id) ?? []);
    const fresh = found.fields.filter(({ id }) => !old.fields.some((field) => field.id === id));
    const typed = changed(old.fields, draft);
    const retitled = title.trim() !== old.title.trim();
    // An edited title keeps the one it started from, so saving can tell if both changed.
    const reworded = isReworded(old.picture, words);
    setDetails({
      title: retitled ? old.title : found.title,
      fields: [...kept, ...fresh],
      picture: reworded ? old.picture : found.picture,
    });
    if (!retitled) setTitle(found.title);
    if (!reworded && found.picture) setWords(found.picture);
    setDraft(
      Object.fromEntries(
        found.fields.map(({ id, value }) => [id, Object.hasOwn(typed, id) ? (draft[id] ?? null) : value]),
      ),
    );
    if (fresh.length > 0) setAdded((ids) => [...ids, ...fresh.map(({ id }) => id)]);
  }

  // Coming back from Leafen: the panel gets the pointer or the focus, or another clip lands.
  useEffect(() => {
    if (!isRow) return;
    let last = Date.now();
    const back = () => {
      if (Date.now() - last < LOOK_AGAIN) return;
      last = Date.now();
      void lookAgain();
    };
    const page = document.documentElement;
    page.addEventListener('pointerenter', back);
    window.addEventListener('focus', back);
    return () => {
      page.removeEventListener('pointerenter', back);
      window.removeEventListener('focus', back);
    };
  }, []);
  const openedWith = useRef(wanted);
  useEffect(() => {
    if (wanted === openedWith.current) return;
    openedWith.current = wanted;
    const { details, title, words, draft, saving } = now.current;
    if (saving) return;
    const typed =
      details &&
      (title !== details.title ||
        isReworded(details.picture, words) ||
        Object.keys(changed(details.fields, draft)).length > 0);
    if (!typed) onClose(false);
    else if (isRow) void lookAgain();
  }, [wanted]);

  async function changeAsk(next: boolean) {
    setAsk(next);
    setProblem('');
    try {
      await send({ type: 'set-asking', pageId: tile.place.pageId, asking: next });
    } catch (error) {
      setAsk(!next);
      setProblem(problemText(error));
    }
  }

  async function save(event: Event) {
    event.preventDefault();
    if (!details || saving) return;
    const half = [...form.current!.querySelectorAll('input')].find((input) => input.validity.badInput);
    if (half) {
      setProblem(`${half.labels?.[0]?.textContent} is not complete. Finish it or clear it, then save again.`);
      half.focus();
      return;
    }
    const values = changed(details.fields, draft);
    const picture = details.picture && isReworded(details.picture, words) ? { was: details.picture, now: words } : undefined;
    if (title.trim() === details.title.trim() && !picture && Object.keys(values).length === 0) {
      onClose(false);
      return;
    }
    const at = document.activeElement as HTMLElement | null;
    setProblem('');
    setSaving(true);
    try {
      await send({ type: 'save-details', id: tile.id, was: details.title, title, values, picture });
      onClose(true);
    } catch (error) {
      setProblem(problemText(error));
      setSaving(false);
      // Disabling the fields dropped the focus.
      requestAnimationFrame(() => focus(at));
    }
  }

  function onKey(event: TargetedKeyboardEvent<HTMLFormElement>) {
    if (event.key !== 'Escape' || event.isComposing || saving) return;
    event.stopPropagation();
    onClose(false);
  }

  function showAll() {
    setAll(true);
    requestAnimationFrame(() =>
      form.current?.querySelector(`[data-field="${FIRST_FIELDS}"]`)?.querySelector<HTMLElement>('input')?.focus(),
    );
  }

  const inSight = (field: Field, index: number) => all || index < FIRST_FIELDS || added.includes(field.id);
  const shown = details?.fields.filter(inSight) ?? [];
  const tucked = details?.fields.filter((field, index) => !inSight(field, index)) ?? [];
  const subject =
    preview === null ? (
      <blockquote class="quoted">{tile.text || NAMELESS}</blockquote>
    ) : (
      <Picture tile={tile} preview={preview} thumb />
    );
  const subjectFirst = isRow || tile.picture !== undefined;
  const ownPage = tile.page?.open !== undefined;
  const wordy = isRow || (tile.picture && !tile.page);
  const action = wordy ? 'Save details' : details?.title ? 'Save title' : 'Add title';

  return (
    <form ref={form} class="details" tabIndex={-1} onSubmit={save} onKeyDown={onKey} noValidate aria-label="Details" aria-busy={!details && !problem}>
      {subjectFirst && subject}
      {!details && !problem && <Waiting lines={wordy ? 3 : 1} />}
      {details && (
        <fieldset class="fields" disabled={saving}>
          <div>
            <label for={`${id}title`}>{isRow ? 'Title' : ownPage ? 'Title of the page' : 'Title for this clip'}</label>
            <input
              ref={titleInput}
              id={`${id}title`}
              class="field"
              value={title}
              onInput={(event) => setTitle(event.currentTarget.value)}
              maxLength={200}
              autocomplete="off"
              aria-describedby={isRow || ownPage ? undefined : `${id}help`}
            />
            {!isRow && !ownPage && (
              <p class="help" id={`${id}help`}>
                Shows as a heading above the clip on the page.
              </p>
            )}
          </div>
          {details.picture && (
            <>
              <Words
                id={`${id}caption`}
                label="Caption"
                help="Optional. Shows under the picture."
                value={words.caption}
                onChange={(caption) => setWords((now) => ({ ...now, caption }))}
              />
              <Words
                id={`${id}alt`}
                label="Alt text"
                help="Optional. Describes the picture for people who cannot see it."
                value={words.alt}
                onChange={(alt) => setWords((now) => ({ ...now, alt }))}
              />
            </>
          )}
          {shown.map((field, index) => (
            <div key={field.id} data-field={index}>
              <Control
                id={`${id}${index}`}
                field={field}
                value={draft[field.id] ?? null}
                onChange={(value) => setDraft((now) => ({ ...now, [field.id]: value }))}
              />
            </div>
          ))}
          {tucked.length > 0 && (
            <button class="more" type="button" onClick={showAll}>
              Show {tucked.length} more: {tucked.map(({ name }) => name).join(', ')}
            </button>
          )}
          {isRow && (
            <div class="setting">
              <Tick checked={ask} onChange={(next) => void changeAsk(next)}>
                Ask every time for {tile.place.title}
              </Tick>
            </div>
          )}
        </fieldset>
      )}
      {!subjectFirst && subject}
      <div class="bottom">
        <p class="why" role="alert">
          {problem}
        </p>
        <div class="acts">
          {details ? (
            <button type="submit" disabled={saving}>
              {saving ? 'Saving' : action}
            </button>
          ) : (
            problem && (
              <button type="button" onClick={() => setRound(round + 1)}>
                Try again
              </button>
            )
          )}
          <button class="quiet" type="button" onClick={() => onClose(false)} disabled={saving}>
            Cancel
          </button>
        </div>
      </div>
    </form>
  );
}

function Words({ id, label, help, value, onChange }: { id: string; label: string; help: string; value: string; onChange(value: string): void }) {
  return (
    <div>
      <label for={id}>{label}</label>
      <textarea
        id={id}
        class="field words-field"
        rows={1}
        maxLength={1000}
        value={value}
        onInput={(event) => onChange(event.currentTarget.value)}
        onKeyDown={(event) => {
          if (event.key !== 'Enter' || event.shiftKey || event.isComposing) return;
          event.preventDefault();
          event.currentTarget.form?.requestSubmit();
        }}
        aria-describedby={`${id}help`}
      />
      <p class="help" id={`${id}help`}>
        {help}
      </p>
    </div>
  );
}

function Waiting({ lines }: { lines: number }) {
  return (
    <div class="fields waiting" aria-hidden="true">
      {Array.from({ length: lines }, (_, line) => (
        <div key={line}>
          <i />
          <i class="field" />
        </div>
      ))}
    </div>
  );
}

interface ControlProps {
  id: string;
  field: Field;
  value: FieldValue;
  onChange(value: FieldValue): void;
}

function Control(props: ControlProps) {
  const { id, field, value, onChange } = props;
  if (field.options) return <Choices {...props} options={field.options} />;
  if (field.type === 'checkbox') {
    return (
      <Tick checked={value === true} onChange={onChange}>
        {field.name}
      </Tick>
    );
  }
  const input = {
    id,
    class: 'field',
    // Numbers stay as typed until saved, or 1.0 would turn into 1 on the way to 1.05.
    value: String(value ?? ''),
    onInput: (event: TargetedInputEvent<HTMLInputElement>) => onChange(event.currentTarget.value),
    autocomplete: 'off',
  };
  return (
    <>
      <label for={id}>{field.name}</label>
      {field.type === 'number' && <input {...input} type="number" step="any" />}
      {field.type === 'date' && <input {...input} type="date" max="9999-12-31" />}
      {field.type === 'text' && <input {...input} />}
      {field.type === 'url' && <input {...input} inputMode="url" />}
    </>
  );
}

function Choices({ id, field, value, options, onChange }: ControlProps & { options: NonNullable<Field['options']> }) {
  const many = field.type === 'multi_select';
  const chosen = Array.isArray(value) ? value : typeof value === 'string' ? [value] : [];
  // Set once, so a chip stays put when it is cleared.
  const [first] = useState(() => new Set([...chosen, ...options.slice(0, FIRST_OPTIONS).map((option) => option.id)]));
  const [all, setAll] = useState(options.length <= MANY_OPTIONS || first.size === options.length);
  const group = useRef<HTMLFieldSetElement>(null);

  function pick(option: string, on: boolean) {
    if (!many) onChange(on ? option : null);
    else onChange(on ? [...chosen, option] : chosen.filter((item) => item !== option));
  }

  function showAll() {
    setAll(true);
    const next = options.findIndex((option) => !first.has(option.id));
    requestAnimationFrame(() => group.current?.querySelectorAll('input')[next]?.focus());
  }

  return (
    <fieldset ref={group}>
      <legend>{field.name}</legend>
      <div class="chips">
        {options
          .filter((option) => all || first.has(option.id))
          .map((option) => {
            const on = chosen.includes(option.id);
            return (
              <label key={option.id} class="chip">
                <input
                  type={many ? 'checkbox' : 'radio'}
                  name={id}
                  checked={on}
                  title={on && !many ? 'Press again to clear' : undefined}
                  // A radio button does not clear by itself, and Chrome sends no click for Space.
                  onClick={() => !many && on && pick(option.id, false)}
                  onKeyDown={(event) => {
                    if (many || !on || event.key !== ' ') return;
                    event.preventDefault();
                    pick(option.id, false);
                  }}
                  onChange={(event) => pick(option.id, event.currentTarget.checked)}
                />
                <span>{option.name}</span>
              </label>
            );
          })}
        {!all && (
          <button class="more" type="button" onClick={showAll} aria-label={`Show all ${options.length} for ${field.name}`}>
            Show all {options.length}
          </button>
        )}
      </div>
    </fieldset>
  );
}

function Tick({ checked, onChange, children }: { checked: boolean; onChange(checked: boolean): void; children: ComponentChildren }) {
  return (
    <label class="tick">
      <input type="checkbox" checked={checked} onChange={(event) => onChange(event.currentTarget.checked)} />
      <span>{children}</span>
    </label>
  );
}

const isReworded = (was: PictureWords | undefined, now: PictureWords) =>
  was !== undefined && (now.caption.trim() !== was.caption.trim() || now.alt.trim() !== was.alt.trim());

const isEmpty = (value: FieldValue) =>
  value === null || value === '' || value === false || (Array.isArray(value) && value.length === 0);

function changed(fields: Field[], draft: Record<string, FieldValue>): Record<string, FieldValue> {
  const values: Record<string, FieldValue> = {};
  for (const { id, type, value: was } of fields) {
    let now = draft[id] ?? null;
    if (type === 'number' && !isEmpty(now)) now = Number(now);
    if (type === 'text' || type === 'url') now = String(now ?? '').trim() === '' ? null : now;
    const same =
      (isEmpty(now) && isEmpty(was)) ||
      (Array.isArray(now) && Array.isArray(was)
        ? now.length === was.length && now.every((item) => was.includes(item))
        : now === was);
    if (!same) values[id] = isEmpty(now) && type !== 'checkbox' ? null : now;
  }
  return values;
}
