import { BLOCK_TYPES, type CapturedPage, type Clip, type PageBlock, type Source, type Span, type TextBlock } from './clip';

const MAX_BLOCKS = 5_000;
const MAX_SPANS = 2_000;
const MAX_BLOCK_CHARS = 100_000;
const MAX_CHARS = 1_000_000;
const MAX_TITLE = 300;
const MAX_LINK = 2_048;
const MAX_COLUMNS = 50;

const MARKS = ['bold', 'italic', 'code', 'strikethrough'] as const;

/** Control characters except tab and newline, bidi overrides and isolates, broken emoji halves. */
const UNSAFE = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069\p{Cs}]/gu;

function clean(text: string): string {
  return text.replace(UNSAFE, '');
}

/** Own plain values only, so a getter never runs and a prototype is never read. */
function field(from: unknown, key: string): unknown {
  if (typeof from !== 'object' || from === null) return undefined;
  return Object.getOwnPropertyDescriptor(from, key)?.value;
}

function parseUrl(raw: unknown, base?: string): URL | null {
  return typeof raw === 'string' && URL.canParse(raw, base) ? new URL(raw, base) : null;
}

/** An absolute http, https or mailto link, or null for anything else. */
export function safeLink(raw: unknown, base?: string): string | null {
  const url = parseUrl(raw, base);
  if (!url || url.href.length > MAX_LINK) return null;
  if (url.protocol === 'mailto:') return url.href;
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  return url.username || url.password ? null : url.href;
}

/** A title or a picture's description: one line, of a sane length. */
export function cleanLine(raw: unknown): string {
  return typeof raw === 'string' ? clean(raw.replace(/\s+/g, ' ').trim().slice(0, MAX_TITLE)).trim() : '';
}

export function checkSource(raw: unknown): Source {
  const url = parseUrl(field(raw, 'url'));
  if (!url || (url.protocol !== 'http:' && url.protocol !== 'https:')) return null;
  url.username = '';
  url.password = '';
  return {
    title: cleanLine(field(raw, 'title')),
    url: url.href,
  };
}

function checkSpan(raw: unknown): Span | null {
  const text = field(raw, 'text');
  if (typeof text !== 'string') return null;
  const span: Span = { text };
  for (const mark of MARKS) if (field(raw, mark) === true) span[mark] = true;
  const link = safeLink(field(raw, 'link'));
  if (link) span.link = link;
  return span;
}

/** Null when malformed or over a limit. Room is how many characters the clip may still hold. */
function checkSpans(raw: unknown, room: number): { spans: Span[]; chars: number } | null {
  if (!Array.isArray(raw) || raw.length > MAX_SPANS) return null;
  const spans: Span[] = [];
  let chars = 0;
  for (let i = 0; i < raw.length; i++) {
    const span = checkSpan(field(raw, String(i)));
    if (!span) return null;
    chars += span.text.length;
    if (chars > MAX_BLOCK_CHARS || chars > room) return null;
    span.text = clean(span.text);
    if (span.text) spans.push(span);
  }
  return { spans, chars };
}

const hasWords = (spans: Span[]) => spans.some((span) => span.text.trim());

/**
 * The trust boundary: `raw` may come from a hostile page. Builds a new clip from
 * known fields. Anything malformed or over a limit refuses the whole clip, so
 * nothing is ever saved with a part quietly missing.
 */
export function checkClip(raw: unknown): (Clip & { blocks: TextBlock[] }) | null {
  const rawBlocks = field(raw, 'blocks');
  if (!Array.isArray(rawBlocks) || rawBlocks.length > MAX_BLOCKS) return null;

  const blocks: TextBlock[] = [];
  let room = MAX_CHARS;
  for (let i = 0; i < rawBlocks.length; i++) {
    const rawBlock = field(rawBlocks, String(i));
    const rawType = field(rawBlock, 'type');
    const type = BLOCK_TYPES.find((known) => known === rawType);
    const checked = type && checkSpans(field(rawBlock, 'spans'), room);
    if (!checked) return null;
    room -= checked.chars;
    if (hasWords(checked.spans)) blocks.push({ type, spans: checked.spans });
  }
  return blocks.length ? { blocks, source: checkSource(field(raw, 'source')) } : null;
}

/** The same boundary for a whole page. A picture is only an address here, and is read later. */
export function checkPage(raw: unknown): CapturedPage | null {
  const rawBlocks = field(raw, 'blocks');
  if (!Array.isArray(rawBlocks) || rawBlocks.length > MAX_BLOCKS) return null;

  const blocks: PageBlock[] = [];
  let room = MAX_CHARS;
  let rowsLeft = MAX_BLOCKS;
  for (let i = 0; i < rawBlocks.length; i++) {
    const rawBlock = field(rawBlocks, String(i));
    const rawType = field(rawBlock, 'type');
    if (rawType === 'picture') {
      const src = safeLink(field(rawBlock, 'src'));
      if (!src || src.startsWith('mailto:')) continue;
      blocks.push({
        type: 'picture',
        src,
        alt: cleanLine(field(rawBlock, 'alt')),
        caption: cleanLine(field(rawBlock, 'caption')),
      });
      continue;
    }
    if (rawType === 'table') {
      const rawRows = field(rawBlock, 'rows');
      if (!Array.isArray(rawRows) || rawRows.length > rowsLeft) return null;
      rowsLeft -= rawRows.length;
      const rows: Span[][][] = [];
      for (let r = 0; r < rawRows.length; r++) {
        const rawRow = field(rawRows, String(r));
        if (!Array.isArray(rawRow) || rawRow.length > MAX_COLUMNS) return null;
        const row: Span[][] = [];
        for (let c = 0; c < rawRow.length; c++) {
          const cell = checkSpans(field(rawRow, String(c)), room);
          if (!cell) return null;
          room -= cell.chars;
          row.push(cell.spans);
        }
        rows.push(row);
      }
      const width = Math.max(0, ...rows.map((row) => row.length));
      if (width === 0) continue;
      for (const row of rows) while (row.length < width) row.push([]);
      blocks.push({ type: 'table', header: field(rawBlock, 'header') === true, rows });
      continue;
    }
    const type = BLOCK_TYPES.find((known) => known === rawType);
    const checked = type && checkSpans(field(rawBlock, 'spans'), room);
    if (!checked) return null;
    room -= checked.chars;
    const language = field(rawBlock, 'language');
    if (hasWords(checked.spans)) {
      blocks.push({
        type,
        spans: checked.spans,
        ...(typeof language === 'string' && /^[a-z0-9+#.-]{1,20}$/.test(language) && { language }),
      });
    }
  }
  return blocks.length ? { blocks, title: cleanLine(field(raw, 'title')) } : null;
}

const wordsIn = (spans: Span[]) => spans.map((span) => span.text).join('');

/** The clip's words, one block per line, cut on a word to at most `max` characters. */
export function plainText(clip: Clip, max: number): string {
  const text = clip.blocks
    .map((block) => {
      if (block.type === 'image') return block.alt;
      return block.type === 'table' ? block.rows.map((row) => row.map(wordsIn).join(' ')).join('\n') : wordsIn(block.spans);
    })
    .join('\n')
    .trim();
  if (text.length <= max) return text;
  const room = Math.max(0, max - 3);
  const head = text.slice(0, room);
  const cut = /\s/.test(text.charAt(room)) ? room : head.search(/\s\S*$/);
  return `${clean(cut > 0 ? head.slice(0, cut) : head).trimEnd()}...`;
}
