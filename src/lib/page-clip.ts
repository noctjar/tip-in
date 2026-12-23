import type { CapturedPage, Clip, FoundPicture, ImageBlock, Source, TextBlock } from './clip';

const MAX_PICTURES = 40;
const MAX_TOTAL = 150_000_000;
const MAX_TIME = 90_000;
const AT_ONCE = 4;

/** Keeps one picture and names it, or null when the site would not share it. */
export type ReadPicture = (src: string) => Promise<{ name: string; size: number } | null>;

function linkTo({ src, alt, caption }: FoundPicture): TextBlock {
  return { type: 'paragraph', spans: [{ text: 'Picture: ' }, { text: caption || alt || 'open it on its site', link: src }] };
}

/** The article as it stands. A picture without bytes is a link, so nothing goes missing in silence. */
export function clipOf(page: CapturedPage, source: Source, own: boolean, names = new Map<string, string>()): Clip {
  return {
    blocks: page.blocks.map((block) => {
      if (block.type !== 'picture') return block;
      const picture = names.get(block.src);
      if (!picture) return linkTo(block);
      const { alt, caption } = block;
      return { type: 'image', picture, alt, ...(caption && { caption }) } satisfies ImageBlock;
    }),
    source,
    page: { title: page.title || source?.title || 'Untitled', own },
  };
}

/** Reads each picture once, a few at a time, within limits that keep a huge page from taking forever. */
export async function readPictures(
  page: CapturedPage,
  read: ReadPicture,
  onProgress: (done: number, of: number) => Promise<void>,
): Promise<Map<string, string>> {
  const found = new Set(page.blocks.flatMap((block) => (block.type === 'picture' ? [block.src] : [])));
  const waiting = [...found].slice(0, MAX_PICTURES);
  const of = waiting.length;
  const names = new Map<string, string>();
  const end = Date.now() + MAX_TIME;
  let room = MAX_TOTAL;
  let done = 0;
  async function work() {
    for (let src = waiting.shift(); src; src = waiting.shift()) {
      if (Date.now() > end || room <= 0) return;
      const kept = await read(src);
      if (kept) {
        room -= kept.size;
        names.set(src, kept.name);
      }
      done += 1;
      await onProgress(done, of);
    }
  }
  if (of > 0) await onProgress(0, of);
  await Promise.all(Array.from({ length: AT_ONCE }, work));
  return names;
}

export const countLinked = (page: CapturedPage, names: Map<string, string>) =>
  page.blocks.filter((block) => block.type === 'picture' && !names.has(block.src)).length;
