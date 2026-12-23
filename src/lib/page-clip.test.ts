import { expect, it, vi } from 'vitest';
import type { CapturedPage, PageBlock } from './clip';
import { clipOf, countLinked, readPictures } from './page-clip';

const picture = (src: string, caption = ''): PageBlock => ({ type: 'picture', src, alt: 'A fern', caption });
const page = (...blocks: PageBlock[]): CapturedPage => ({ title: 'Sun prints', blocks });
const none = async () => {};

it('reads each address once and links to a picture the site would not share', async () => {
  const article = page(picture('https://a.test/1', 'Plate one'), picture('https://a.test/2'), picture('https://a.test/1'));
  const read = vi.fn(async (src: string) => (src.endsWith('1') ? { name: 'kept', size: 5 } : null));
  const steps: string[] = [];
  const names = await readPictures(article, read, async (done, of) => void steps.push(`${done}/${of}`));
  expect(read).toHaveBeenCalledTimes(2);
  expect(steps).toEqual(['0/2', '1/2', '2/2']);
  expect(countLinked(article, names)).toBe(1);
  expect(clipOf(article, null, true, names)).toEqual({
    source: null,
    page: { title: 'Sun prints', own: true },
    blocks: [
      { type: 'image', picture: 'kept', alt: 'A fern', caption: 'Plate one' },
      { type: 'paragraph', spans: [{ text: 'Picture: ' }, { text: 'A fern', link: 'https://a.test/2' }] },
      { type: 'image', picture: 'kept', alt: 'A fern' },
    ],
  });
});

it('stops at forty pictures, or when they add up to too much', async () => {
  const many = page(...Array.from({ length: 60 }, (_, i) => picture(`https://a.test/${i}`)));
  expect((await readPictures(many, async (src) => ({ name: src, size: 1 }), none)).size).toBe(40);
  const heavy = await readPictures(many, async (src) => ({ name: src, size: 100_000_000 }), none);
  expect(heavy.size).toBeLessThanOrEqual(5);
});
