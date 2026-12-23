import { safeLink } from '@/lib/check-clip';
import { Problem } from '@/lib/problem';
import type { Details, Field, FieldValue } from '@/lib/view';
import type { Json } from './request';

type Cell = { type: string; value: unknown };

/** Leafen's name for each type the panel can edit, and ours. */
const TYPES = new Map<unknown, Field['type']>([
  ['rich_text', 'text'],
  ['number', 'number'],
  ['select', 'select'],
  ['multi_select', 'multi_select'],
  ['status', 'status'],
  ['date', 'date'],
  ['checkbox', 'checkbox'],
  ['url', 'url'],
]);
const MAX_FACTS = 6;
const MAX_FACT = 280;

export function canFill(access: unknown): boolean {
  const { restricted, level } = (access ?? {}) as Json;
  return !restricted || level === 'edit' || level === 'edit_values';
}

/** Leaves out every field whose value the panel would damage by saving it back. */
export function readDetails(answer: Json): Details & { titleId: string } {
  const row = (answer.row ?? {}) as Json;
  const cells = (row.values ?? {}) as Record<string, Json | undefined>;
  const closed = new Set([...asList(row.hiddenValues), ...asList(row.readOnlyValues)]);
  const properties = asList(answer.properties) as Json[];
  const title = properties.find(({ type }) => type === 'title');
  if (!title) throw new Problem('Leafen sent an answer we could not read. Try again.');

  const fields = properties.flatMap((property): Field[] => {
    const id = String(property.id);
    const type = TYPES.get(property.type);
    if (!type || closed.has(id) || !canFill(property.access)) return [];
    const options =
      type === 'select' || type === 'multi_select' || type === 'status'
        ? (asList((property.config as Json | undefined)?.options) as Json[]).map((option) => ({
            id: String(option.id),
            name: String(option.name ?? ''),
          }))
        : undefined;
    const value = readValue(type, cells[id], options);
    if (value === undefined) return [];
    return [{ id, name: String(property.name ?? ''), type, ...(options && { options }), value }];
  });
  const titleId = String(title.id);
  return { titleId, title: String(cells[titleId]?.value ?? ''), fields };
}

/** Undefined when the panel cannot hold all of it. */
function readValue(type: Field['type'], cell: Json | undefined, options: Field['options']): FieldValue | undefined {
  const value = cell?.value ?? null;
  if (type === 'checkbox') return value === true;
  if (value === null || value === '') return null;
  switch (type) {
    case 'text': {
      const marked = (asList(cell?.spans) as Json[]).some((span) => Object.keys(span).some((key) => key !== 'text'));
      return marked || typeof value !== 'string' ? undefined : value;
    }
    case 'number':
      return typeof value === 'number' ? value : undefined;
    case 'url':
      return String(value);
    case 'date': {
      const { start, ...rest } = value as Json;
      return isDay(start) && !Object.values(rest).some(Boolean) ? start : undefined;
    }
    case 'multi_select': {
      const known = asList(value).map(String).filter((id) => options?.some((option) => option.id === id));
      return known.length ? known : null;
    }
    default:
      return options?.some(({ id }) => id === value) ? String(value) : null;
  }
}

/** The fields as they will be, with `values` checked and put in. */
export function change(fields: Field[], values: Record<string, FieldValue>): Field[] {
  if (Object.keys(values).some((id) => !fields.some((field) => field.id === id))) {
    throw new Problem('A field changed in Leafen meanwhile. Open the details again.');
  }
  return fields.map((field) =>
    Object.hasOwn(values, field.id) ? { ...field, value: checked(field, values[field.id] ?? null) } : field,
  );
}

function checked({ name, type, options }: Field, value: FieldValue): FieldValue {
  if (type === 'checkbox') {
    if (value === null || typeof value === 'boolean') return value === true;
    throw new Problem(`${name} can only be ticked or not.`);
  }
  if (value === null || value === '') return null;
  const isOption = (id: unknown) => options?.some((option) => option.id === id);
  switch (type) {
    case 'text':
      if (typeof value === 'string') return value;
      throw new Problem(`${name} takes text.`);
    case 'number':
      if (typeof value === 'number' && Number.isFinite(value)) return value;
      throw new Problem(`${name} takes a number.`);
    case 'date':
      if (isDay(value)) return value;
      throw new Problem(`${name} takes a date.`);
    case 'url': {
      const link = safeLink(value);
      if (link) return link;
      throw new Problem(`${name} takes a full web address, such as https://example.com.`);
    }
    case 'multi_select':
      if (Array.isArray(value) && value.every(isOption)) return value.length ? [...new Set(value)] : null;
      break;
    default:
      if (isOption(value)) return value;
  }
  throw new Problem(`That choice for ${name} is no longer in Leafen. Open the details again.`);
}

export function toCell({ type, value }: Field): Cell {
  return {
    type: type === 'text' ? 'rich_text' : type,
    value: type === 'date' && value !== null ? { start: value } : value,
  };
}

/** What the tile shows, in words. The source has its own line there. */
export function factsOf(fields: Field[], sources: unknown[]): { name: string; value: string }[] {
  const wordsFor = ({ type, value, options }: Field): string => {
    if (value === null || value === false) return '';
    if (type === 'checkbox') return 'Yes';
    if (type === 'url' && sources.includes(value)) return '';
    if (!options) return String(value);
    const chosen = Array.isArray(value) ? value : [value];
    return chosen.map((id) => options.find((option) => option.id === id)?.name ?? '').join(', ');
  };
  return fields
    .map((field) => ({ name: field.name, value: wordsFor(field).trim().slice(0, MAX_FACT) }))
    .filter(({ value }) => value)
    .slice(0, MAX_FACTS);
}

const asList = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

function isDay(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const day = new Date(`${value}T00:00:00Z`);
  // Without the second look, 31 February would pass as a day in March.
  return !Number.isNaN(day.getTime()) && day.toISOString().startsWith(value);
}
