import { useEffect, useRef, useState } from 'preact/hooks';
import { blocksFromHtml } from '@/lib/capture';
import type { ClipBlock } from '@/lib/clip';

export function blocksFromDrop(html: string, text: string): ClipBlock[] {
  const blocks = html ? blocksFromHtml(html, 'about:blank') : [];
  if (blocks.length > 0) return blocks;
  return text
    .split(/\r?\n\s*\n/)
    .map((chunk) => chunk.trim())
    .filter(Boolean)
    .map((chunk) => ({ type: 'paragraph', spans: [{ text: chunk }] }));
}

export type Dropped =
  | { kind: 'text'; blocks: ClipBlock[] }
  /** A picture that came without its bytes. */
  | { kind: 'link'; alt: string; url: string }
  /** LeftOut says which files will not be saved and why. May be empty. */
  | { kind: 'files'; alt: string; files: File[]; leftOut: string };

const MAX_BYTES = 25_000_000;
const MAX_FILES = 10;

/** What a dragged piece of HTML says about its picture, when it holds just one. */
function pictureIn(html: string): { alt: string; url: string; alone: boolean } | null {
  const { body } = new DOMParser().parseFromString(html, 'text/html');
  const images = body.querySelectorAll('img');
  const [image] = images;
  if (!image || images.length > 1) return null;
  const src = image.getAttribute('src') ?? '';
  const known = URL.canParse(src) && /^(https?|data|blob):$/.test(new URL(src).protocol);
  return {
    alt: image.getAttribute('alt')?.trim() ?? '',
    url: known ? new URL(src).href : '',
    alone: !body.textContent.trim(),
  };
}

/** Reads everything at once: Chrome empties the transfer when the drop event ends. */
export function readDrop(transfer: Pick<DataTransfer, 'files' | 'getData'>): Dropped {
  const html = transfer.getData('text/html');
  const files = [...transfer.files];
  const pictures = files.filter((file) => file.type.startsWith('image/'));
  const inHtml = html ? pictureIn(html) : null;
  if (pictures.length === 0 && inHtml?.alone && inHtml.url) return { kind: 'link', alt: inHtml.alt, url: inHtml.url };
  if (files.length === 0) return { kind: 'text', blocks: blocksFromDrop(html, transfer.getData('text/plain')) };

  const small = pictures.filter((file) => file.size <= MAX_BYTES);
  const leftOut: string[] = [];
  if (pictures.length === 0) leftOut.push('Only pictures and text can be saved here. Drop a picture, or select some text and drag that.');
  else if (pictures.length < files.length) leftOut.push('Files that are not pictures were left out.');
  if (small.length < pictures.length) leftOut.push('Pictures over 25 MB cannot be saved. Make a smaller copy and drop that.');
  if (small.length > MAX_FILES) leftOut.push(`Only the first ${MAX_FILES} pictures were taken. Drop the others again.`);
  return { kind: 'files', alt: inHtml?.alt ?? '', files: small.slice(0, MAX_FILES), leftOut: leftOut.join(' ') };
}

const isUsable = ({ types }: DataTransfer) => ['Files', 'text/html', 'text/plain'].some((type) => types.includes(type));

/** Makes the whole panel a drop target. True while something usable is over it. */
export function useDrop(enabled: boolean, onDrop: (dropped: Dropped) => void): boolean {
  const [over, setOver] = useState(false);
  const latest = useRef(onDrop);
  latest.current = onDrop;

  useEffect(() => {
    let fromHere = false;
    const usable = (event: DragEvent): event is DragEvent & { dataTransfer: DataTransfer } =>
      enabled && !fromHere && event.dataTransfer !== null && isUsable(event.dataTransfer);

    const start = () => {
      fromHere = true;
    };
    const end = () => {
      fromHere = false;
    };
    // Always prevented: otherwise Chrome opens a dropped link or file in the panel.
    const move = (event: DragEvent) => {
      event.preventDefault();
      const ok = usable(event);
      if (event.dataTransfer) event.dataTransfer.dropEffect = ok ? 'copy' : 'none';
      setOver(ok);
    };
    const leave = (event: DragEvent) => {
      if (event.relatedTarget === null) setOver(false);
    };
    const drop = (event: DragEvent) => {
      event.preventDefault();
      setOver(false);
      if (!usable(event)) return;
      latest.current(readDrop(event.dataTransfer));
    };

    const listening = new AbortController();
    const { signal } = listening;
    document.addEventListener('dragstart', start, { signal });
    document.addEventListener('dragend', end, { signal });
    document.addEventListener('dragover', move, { signal });
    document.addEventListener('dragleave', leave, { signal });
    document.addEventListener('drop', drop, { signal });
    return () => listening.abort();
  }, [enabled]);

  return over;
}
