import { safeLink } from './check-clip';
import type { Clip, TextBlock, Span } from './clip';

type Marks = Omit<Span, 'text'>;

interface Context {
  type: TextBlock['type'];
  listItem: 'bulleted_list_item' | 'numbered_list_item';
  marks: Marks;
}

const START: Context = { type: 'paragraph', listItem: 'bulleted_list_item', marks: {} };

const SKIPPED = new Set(
  'script style noscript template svg iframe object head select textarea'.split(' '),
);
/** Always start a new block. */
const TYPED = new Set('h1 h2 h3 h4 h5 h6 blockquote ul ol menu li pre'.split(' '));
/** Start a new paragraph, or only a new line inside a quote, list item, heading or code. */
const PLAIN = new Set(
  ('p div section article main aside nav header footer address figure figcaption form fieldset ' +
    'legend details summary dialog dl dt dd table caption tr hr center').split(' '),
);

function isHidden(el: Element): boolean {
  return (
    el.hasAttribute('hidden') ||
    el.getAttribute('aria-hidden') === 'true' ||
    (el as HTMLElement).style?.display === 'none'
  );
}

/** What the text inside `el` is, given what surrounds `el`. */
function enter(context: Context, el: Element, baseUrl: string): Context {
  if (context.type === 'code') return context;
  const mark = (marks: Marks) => ({ ...context, marks: { ...context.marks, ...marks } });
  switch (el.localName) {
    case 'h1':
      return { ...context, type: 'heading_1' };
    case 'h2':
      return { ...context, type: 'heading_2' };
    case 'h3':
    case 'h4':
    case 'h5':
    case 'h6':
      return { ...context, type: 'heading_3' };
    case 'blockquote':
      return { ...context, type: 'quote' };
    case 'ul':
    case 'menu':
      return { ...context, listItem: 'bulleted_list_item' };
    case 'ol':
      return { ...context, listItem: 'numbered_list_item' };
    case 'li':
      return { ...context, type: context.listItem };
    case 'pre':
      return { ...context, type: 'code', marks: {} };
    case 'strong':
    case 'b':
      return mark({ bold: true });
    case 'em':
    case 'i':
      return mark({ italic: true });
    case 's':
    case 'del':
    case 'strike':
      return mark({ strikethrough: true });
    case 'code':
      return mark({ code: true });
    case 'a': {
      const link = safeLink(el.getAttribute('href'), baseUrl);
      return link ? mark({ link }) : context;
    }
    default:
      return context;
  }
}

function sameMarks(a: Marks, b: Marks): boolean {
  return (
    a.bold === b.bold &&
    a.italic === b.italic &&
    a.code === b.code &&
    a.strikethrough === b.strikethrough &&
    a.link === b.link
  );
}

/** Special may turn an element into a block of its own. Null means it is read like any other. */
function collect<T = never>(
  root: Node,
  baseUrl: string,
  start: Context,
  special?: (el: Element) => T | null,
): (TextBlock | T)[] {
  const blocks: (TextBlock | T)[] = [];
  let spans: Span[] = [];
  let lineBreakDue = false;

  function append(text: string, marks: Marks) {
    const last = spans.at(-1);
    if (last && sameMarks(last, marks)) last.text += text;
    else spans.push({ text, ...marks });
  }

  function write(raw: string, { type, marks }: Context) {
    const before = spans.at(-1)?.text ?? '';
    let text = raw;
    if (type === 'code') text = raw.replace(/\r\n?/g, '\n');
    else {
      text = raw.replace(/[ \t\n\r\f]+/g, ' ');
      if (!before || lineBreakDue || /[ \n]$/.test(before)) text = text.replace(/^ /, '');
    }
    if (!text) return;
    if (lineBreakDue && before && !before.endsWith('\n')) append('\n', {});
    lineBreakDue = false;
    append(text, marks);
  }

  function finish(type: TextBlock['type']) {
    for (let last = spans.at(-1); last; last = spans.at(-1)) {
      last.text = last.text.trimEnd();
      if (last.text) break;
      spans.pop();
    }
    if (spans.length) blocks.push({ type, spans });
    spans = [];
    lineBreakDue = false;
  }

  function walk(node: Node, context: Context) {
    if (node.nodeType === Node.TEXT_NODE) {
      write(node.nodeValue ?? '', context);
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) {
      for (const child of node.childNodes) walk(child, context);
      return;
    }
    const el = node as Element;
    const tag = el.localName;
    if (SKIPPED.has(tag) || isHidden(el)) return;
    if (tag === 'br') {
      if (spans.length || context.type === 'code') append('\n', {});
      return;
    }

    const whole = special?.(el);
    if (whole) {
      finish(context.type);
      blocks.push(whole);
      return;
    }

    const inner = enter(context, el, baseUrl);
    const typed = TYPED.has(tag);
    const edge = (type: TextBlock['type']) => {
      if (!typed && !PLAIN.has(tag)) return;
      // Code often wraps each line in its own element. It is still one block.
      const splits = context.type !== 'code' && (typed || context.type === 'paragraph');
      if (splits) finish(type);
      else lineBreakDue = true;
    };
    edge(context.type);
    for (const child of el.childNodes) walk(child, inner);
    edge(inner.type);
    if (tag === 'td' || tag === 'th') write(' ', context);
  }

  walk(root, start);
  finish(start.type);
  return blocks;
}

export function blocksFromNode<T = never>(
  root: Node,
  baseUrl: string,
  special?: (el: Element) => T | null,
): (TextBlock | T)[] {
  return collect(root, baseUrl, START, special);
}

/** DOMParser documents are inert: no script runs and nothing is fetched. */
export function blocksFromHtml(html: string, baseUrl: string): TextBlock[] {
  return blocksFromNode(new DOMParser().parseFromString(html, 'text/html').body, baseUrl);
}

/** A range inside a heading or link holds only its text, so look outward for the rest. */
function blocksFromRange(range: Range): TextBlock[] {
  const ancestor = range.commonAncestorContainer;
  const around: Element[] = [];
  let el = ancestor.nodeType === Node.ELEMENT_NODE ? (ancestor as Element) : ancestor.parentElement;
  for (; el; el = el.parentElement) around.unshift(el);
  const context = around.reduce((outer, next) => enter(outer, next, document.baseURI), START);
  return collect(range.cloneContents(), document.baseURI, context);
}

/** Also catches a password shown as text, and sign-in codes and card numbers. */
const SECRET_FIELD = /password|one-time-code|cc-/i;

function blocksFromField(field: Element | null): TextBlock[] {
  const isText =
    field instanceof HTMLTextAreaElement ||
    (field instanceof HTMLInputElement && ['text', 'search', 'url', 'tel'].includes(field.type));
  if (!isText || SECRET_FIELD.test(field.getAttribute('autocomplete') ?? '')) return [];
  return field.value
    .slice(field.selectionStart ?? 0, field.selectionEnd ?? 0)
    .split('\n')
    .filter((line) => line.trim())
    .map((line) => ({ type: 'paragraph', spans: [{ text: line.trim() }] }));
}

export function captureSelection(): Clip | null {
  const selection = window.getSelection();
  const blocks: TextBlock[] = [];
  for (let i = 0; selection && i < selection.rangeCount; i++) {
    blocks.push(...blocksFromRange(selection.getRangeAt(i)));
  }
  if (!blocks.length) blocks.push(...blocksFromField(document.activeElement));
  if (!blocks.length) return null;

  const url = new URL(location.href);
  url.username = '';
  url.password = '';
  return { blocks, source: { title: document.title, url: url.href } };
}
