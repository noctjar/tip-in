import Defuddle from 'defuddle';
import { blocksFromNode } from './capture';
import type { CapturedPage, FoundPicture, PageBlock, Span, TableBlock, TextBlock } from './clip';

/** Smaller ones are icons, avatars and trackers. */
const MIN_PICTURE = 80;
/** Below this the reader most likely found a caption or a teaser, not the article. */
const SHORT_ARTICLE = 250;
/** A main picture starts within about the first screen and a half. */
const NEAR_TOP = 1400;
const FURNITURE =
  'nav, header, footer, aside, button, dialog, form, [role=navigation], [role=banner], [role=contentinfo], [role=search], [role=dialog]';

/** The page as it is now, minus what cannot be seen. The page itself is never changed. */
function copyOfPage(): Document {
  const copy = document.cloneNode(true) as Document;
  const live = document.body.getElementsByTagName('*');
  const copied = [...copy.body.getElementsByTagName('*')];
  const drop: (Element | Text)[] = [];
  for (let i = 0; i < live.length; i++) {
    const el = live[i];
    const twin = copied[i];
    if (!el || !twin) break;
    const { display, visibility } = getComputedStyle(el);
    if (display === 'none') {
      // Scripts count as hidden, but this kind may hold the article's full text.
      if (twin.matches('script[type="application/ld+json"]')) copy.head.append(twin);
      else drop.push(twin);
      continue;
    }
    // Something inside a hidden element can still be shown, so only its own words go.
    if (visibility === 'hidden' || visibility === 'collapse') {
      drop.push(...([...twin.childNodes].filter(({ nodeType }) => nodeType === Node.TEXT_NODE) as Text[]));
      if (el instanceof HTMLImageElement) drop.push(twin);
      continue;
    }
    if (el instanceof HTMLImageElement) {
      const src = sourceOf(el);
      if (src) twin.setAttribute('src', src);
      else drop.push(twin);
      // The reader would otherwise choose another size, which the page may not have loaded.
      twin.removeAttribute('srcset');
    }
    // Some sites keep code samples inside a component, which a copy leaves out.
    for (const pre of el.shadowRoot?.querySelectorAll('pre') ?? []) {
      if (getComputedStyle(pre).display !== 'none') twin.append(copy.importNode(pre, true));
    }
  }
  for (const twin of drop) twin.remove();
  for (const el of copy.querySelectorAll('.mw-editsection, picture > source')) el.remove();
  for (const link of copy.querySelectorAll('h1 a, h2 a, h3 a, h4 a, h5 a, h6 a')) {
    if (/^[#¶§]?$/.test(link.textContent.trim()) && !link.querySelector('img')) link.remove();
  }
  return copy;
}

/** Empty for a picture not worth keeping. */
function sourceOf(image: HTMLImageElement): string {
  const { naturalWidth: width, naturalHeight: height } = image;
  if (width > 0 && (width < MIN_PICTURE || height < MIN_PICTURE)) return '';
  const { lazySrc, src, original } = image.dataset;
  // Pictures further down the page may not be loaded yet, with their address kept aside.
  const waiting = [lazySrc, src, original].find(Boolean);
  const shown = image.currentSrc || image.src;
  const best = waiting && (!shown || shown.startsWith('data:') || width === 0) ? waiting : shown;
  if (!URL.canParse(best, document.baseURI)) return '';
  const url = new URL(best, document.baseURI);
  return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : '';
}

const spansOf = (blocks: TextBlock[]): Span[] =>
  blocks.flatMap(({ spans }, index) => (index ? [{ text: '\n' }, ...spans] : spans));

/** Null for a table that only lays out the page. */
function readTable(table: HTMLTableElement): TableBlock | null {
  if (table.querySelector('table, pre, img, h1, h2, h3') || table.getAttribute('role') === 'presentation') return null;
  const rows = [...table.querySelectorAll('tr')].map((row) => [...row.querySelectorAll('th, td')]);
  const filled = rows.filter((row) => row.some((cell) => cell.textContent.trim()));
  if (filled.length < 2 || !filled.some((row) => row.length > 1)) return null;
  return {
    type: 'table',
    header: filled[0]?.every((cell) => cell.localName === 'th') ?? false,
    rows: filled.map((row) =>
      row.flatMap((cell) => {
        const span = Math.min(50, Math.max(1, Number(cell.getAttribute('colspan')) || 1));
        return [spansOf(blocksFromNode(cell, document.baseURI)), ...Array.from({ length: span - 1 }, () => [])];
      }),
    ),
  };
}

function readCode(pre: Element): TextBlock | null {
  const [block] = blocksFromNode(pre, document.baseURI);
  if (!block) return null;
  const named = [pre.querySelector('code'), pre, pre.parentElement, pre.parentElement?.parentElement]
    .map((el) => /(?:^|\s)(?:lang(?:uage)?-|highlight-source-)([\w+#.-]+)/.exec(el?.className ?? '')?.[1])
    .find(Boolean);
  return { type: 'code', spans: block.spans, ...(named && { language: named.toLowerCase() }) };
}

const captionOf = (figure: Element | null) =>
  figure?.querySelector('figcaption')?.textContent.replace(/\s+/g, ' ').trim() ?? '';

function readPicture(image: Element, caption = ''): FoundPicture | null {
  const src = image.getAttribute('src');
  if (!src || !URL.canParse(src, document.baseURI)) return null;
  return { type: 'picture', src: new URL(src, document.baseURI).href, alt: image.getAttribute('alt') ?? '', caption };
}

function special(el: Element): PageBlock | null {
  switch (el.localName) {
    case 'img':
      return readPicture(el);
    case 'figure': {
      const [image, another] = el.querySelectorAll('img');
      if (!image || another || el.querySelector('table, pre, blockquote')) return null;
      return readPicture(image, captionOf(el));
    }
    case 'table':
      return readTable(el as HTMLTableElement);
    case 'pre':
      return readCode(el);
    default:
      return null;
  }
}

const blocksIn = (root: Node): PageBlock[] => blocksFromNode<PageBlock>(root, document.baseURI, special);

const lengthOf = (blocks: PageBlock[]) =>
  blocks.reduce((sum, block) => sum + ('spans' in block ? block.spans.reduce((n, { text }) => n + text.length, 0) : 0), 0);

/** For pages with no article in them, such as a gallery or a list of links. */
function everything(): PageBlock[] {
  const copy = copyOfPage();
  const main = copy.querySelector('main, [role=main]') ?? copy.body;
  for (const el of main.querySelectorAll(FURNITURE)) el.remove();
  return blocksIn(main);
}

/** Only parse is used. It asks no server anything, unlike parseAsync, which is switched off too. */
function readArticle(): { title: string; blocks: PageBlock[] } {
  const { title, content } = new Defuddle(copyOfPage(), {
    url: document.baseURI,
    useAsync: false,
    fetch: () => Promise.reject(new Error('The page reader may not use the network')),
  }).parse();
  // A parsed document is inert: no script in it runs and no picture in it loads.
  const { body } = new DOMParser().parseFromString(content, 'text/html');
  // When the page shows only part of an article, its text comes from the page's own data, with bare line breaks.
  if (!body.firstElementChild) {
    const paragraphs = body.textContent.split(/\n+/).map((text) => {
      const p = body.ownerDocument.createElement('p');
      p.textContent = text;
      return p;
    });
    body.replaceChildren(...paragraphs);
  }
  // Without brackets, note 1 after 1871 reads as 18711. Links between notes lead nowhere once saved.
  for (const note of body.querySelectorAll('sup[id^="fnref"]')) note.textContent = `[${note.textContent.trim()}]`;
  for (const back of body.querySelectorAll('a.footnote-backref')) back.remove();
  return { title, blocks: blocksIn(body) };
}

/** Sizes and formats of one picture differ only after the question mark. */
const fileOf = ({ src }: FoundPicture) => src.split(/[?#]/)[0];

function withoutRepeats(blocks: PageBlock[]): PageBlock[] {
  const seen = new Set<string>();
  return blocks.filter((block) => block.type !== 'picture' || (!seen.has(block.src) && seen.add(block.src)));
}

/** Many sites put the main picture above the article, where the reader does not look. */
function leadPicture(): FoundPicture | null {
  const lead = [...document.querySelectorAll('img')].find(
    (image) =>
      image.naturalWidth >= 400 &&
      image.naturalHeight >= 200 &&
      image.getClientRects().length > 0 &&
      image.getBoundingClientRect().top + scrollY < NEAR_TOP &&
      !image.closest(FURNITURE) &&
      // An advertisement leads to another site.
      (image.closest('a')?.hostname ?? location.hostname) === location.hostname,
  );
  const src = lead && sourceOf(lead);
  return src ? { type: 'picture', src, alt: lead.alt, caption: captionOf(lead.closest('figure')) } : null;
}

export function capturePage(): CapturedPage | null {
  if (!document.body) return null;
  const article = readArticle();
  let { blocks } = article;
  if (lengthOf(blocks) < SHORT_ARTICLE) {
    const all = everything();
    if (all.length > 0) blocks = all;
  }
  const lead = blocks.length > 0 && leadPicture();
  if (lead && !blocks.some((block) => block.type === 'picture' && fileOf(block) === fileOf(lead))) {
    blocks = [lead, ...blocks];
  }
  blocks = withoutRepeats(blocks);
  const title = (article.title || document.title).replace(/\s+/g, ' ').trim();
  const at = blocks[0]?.type === 'picture' ? 1 : 0;
  const first = blocks[at];
  // The title is kept apart, so do not say it twice.
  if (first && 'spans' in first && first.type.startsWith('heading') && spansOf([first]).map(({ text }) => text).join('').trim() === title) {
    blocks = blocks.filter((block) => block !== first);
  }
  return blocks.length ? { title, blocks } : null;
}
