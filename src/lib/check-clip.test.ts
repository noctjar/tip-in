import { describe, expect, it } from 'vitest';
import { checkClip, checkPage, plainText } from './check-clip';
import type { Clip } from './clip';

const block = (...spans: unknown[]) => ({ type: 'paragraph', spans });
const clip = (...blocks: unknown[]) => ({ blocks, source: null });
const linkOf = (link: unknown) =>
  checkClip(clip(block({ text: 'x', link })))?.blocks[0]?.spans[0]?.link;

describe('checkClip', () => {
  it('rebuilds the clip from known fields only', () => {
    const raw = {
      blocks: [{ type: 'quote', id: 'x', spans: [{ text: 'hi', bold: true, italic: 'yes', color: 'red' }] }],
      source: { title: ' T ', url: 'https://user:pw@a.test/p?q=1', extra: 1 },
      place: 'elsewhere',
    };
    expect(checkClip(raw)).toEqual({
      blocks: [{ type: 'quote', spans: [{ text: 'hi', bold: true }] }],
      source: { title: 'T', url: 'https://a.test/p?q=1' },
    });
  });

  it.each([
    'javascript:alert(1)',
    ' java\nscript:alert(1)',
    'data:text/html,<b>x</b>',
    'blob:https://a.test/1',
    'file:///etc/passwd',
    'chrome-extension://abc/x.html',
    'https://user:pw@a.test/',
    'https://user@a.test/',
    '/relative',
    `https://a.test/${'a'.repeat(3000)}`,
    7,
    { toString: () => 'https://a.test/' },
  ])('drops the link %j and keeps the text', (link) => {
    const checked = checkClip(clip(block({ text: 'x', link })));
    expect(checked?.blocks[0]?.spans).toEqual([{ text: 'x' }]);
  });

  it('keeps http, https and mailto links', () => {
    expect(linkOf('http://a.test/x')).toBe('http://a.test/x');
    expect(linkOf('https://a.test/x')).toBe('https://a.test/x');
    expect(linkOf('mailto:a@b.test')).toBe('mailto:a@b.test');
  });

  it.each([
    null,
    undefined,
    'text',
    [],
    {},
    { blocks: 'x' },
    { blocks: { length: 1, 0: block({ text: 'x' }) } },
    clip(),
    clip(null),
    clip({ type: 'image', spans: [{ text: 'x' }] }),
    clip({ type: 'constructor', spans: [{ text: 'x' }] }),
    clip({ type: ['paragraph'], spans: [{ text: 'x' }] }),
    clip({ type: 'paragraph', spans: 'x' }),
    clip(block('x')),
    clip(block({ text: 5 })),
    clip(block({ text: { toString: () => 'x' } })),
    clip(block({ text: ' \n\u0000\u202e ' })),
    { blocks: new Array(3) },
  ])('refuses %j', (raw) => {
    expect(checkClip(raw)).toBeNull();
  });

  it('does not read or change prototypes', () => {
    const raw: unknown = JSON.parse(
      '{"__proto__":{"blocks":[]},"constructor":{"prototype":{"bad":1}},' +
        '"blocks":[{"type":"paragraph","spans":[{"text":"x","__proto__":{"bold":true}}]}]}',
    );
    const checked = checkClip(raw);
    expect(checked).toEqual({ blocks: [{ type: 'paragraph', spans: [{ text: 'x' }] }], source: null });
    const span = checked?.blocks[0]?.spans[0] ?? {};
    expect(Object.getPrototypeOf(span)).toBe(Object.prototype);
    expect('bad' in {}).toBe(false);
    expect(checkClip(Object.create(clip(block({ text: 'x' }))))).toBeNull();
  });

  it('never runs a getter', () => {
    let ran = false;
    const trap = {
      get: () => {
        ran = true;
        return 'x';
      },
      enumerable: true,
    };
    expect(checkClip(Object.defineProperty({}, 'blocks', trap))).toBeNull();
    expect(checkClip(clip(block(Object.defineProperty({}, 'text', trap))))).toBeNull();
    expect(checkClip(clip(block(Object.defineProperty({ text: 'x' }, 'link', trap))))).not.toBeNull();
    expect(ran).toBe(false);
  });

  it('strips control and bidi override characters but keeps lines, tabs and emoji', () => {
    const text = 'a\u0000\u001b\u009f\u202e\u2066b\n\tc \u{1f600}\ud83d';
    expect(checkClip(clip(block({ text })))?.blocks[0]?.spans[0]?.text).toBe('ab\n\tc \u{1f600}');
  });

  it.each(['javascript:1', 'file:///x', 'about:blank', 'nope', 5, undefined])(
    'has no source for the address %j',
    (url) => {
      expect(checkClip({ ...clip(block({ text: 'x' })), source: { title: 't', url } })?.source).toBeNull();
    },
  );

  it('limits the title', () => {
    const source = { title: 'a'.repeat(1000), url: 'https://a.test/' };
    expect(checkClip({ ...clip(block({ text: 'x' })), source })?.source?.title).toHaveLength(300);
  });

  it('refuses anything over a limit and allows the limit itself', () => {
    const blocks = (count: number, size: number) =>
      clip(...Array.from({ length: count }, () => block({ text: 'a'.repeat(size) })));
    const spans = (count: number) => clip(block(...Array.from({ length: count }, () => ({ text: 'a' }))));
    expect(checkClip(blocks(5000, 1))).not.toBeNull();
    expect(checkClip(blocks(5001, 1))).toBeNull();
    expect(checkClip(spans(2000))).not.toBeNull();
    expect(checkClip(spans(2001))).toBeNull();
    expect(checkClip(blocks(10, 100_000))).not.toBeNull();
    expect(checkClip(blocks(1, 100_001))).toBeNull();
    expect(checkClip(blocks(11, 100_000))).toBeNull();
    expect(checkClip({ blocks: new Array(4_000_000_000) })).toBeNull();
  });
});

describe('plainText', () => {
  const of = (...lines: string[]): Clip => ({
    blocks: lines.map((text) => ({ type: 'paragraph', spans: [{ text }] })),
    source: null,
  });

  it('joins blocks and leaves short text alone', () => {
    expect(plainText(of('one', 'two'), 7)).toBe('one\ntwo');
  });

  it('cuts on a word and stays within the limit', () => {
    expect(plainText(of('one two three'), 10)).toBe('one two...');
    expect(plainText(of('one two three'), 12)).toBe('one two...');
    expect(plainText(of('a'.repeat(50)), 10)).toBe('aaaaaaa...');
  });
});

describe('checkPage', () => {
  const words = (text: string) => [{ text }];

  it('rebuilds pictures, tables and code from known fields', () => {
    expect(
      checkPage({
        title: ' Sun\nprints ',
        own: true,
        blocks: [
          { type: 'picture', src: 'https://a.test/1.jpg', alt: ' A\nfern ', caption: 7, picture: 'someone-elses' },
          { type: 'table', header: 'yes', rows: [[words('a'), words('b')], [words('c')]] },
          { type: 'code', spans: words('x'), language: 'js' },
          { type: 'code', spans: words('y'), language: '<script>' },
        ],
      }),
    ).toEqual({
      title: 'Sun prints',
      blocks: [
        { type: 'picture', src: 'https://a.test/1.jpg', alt: 'A fern', caption: '' },
        { type: 'table', header: false, rows: [[words('a'), words('b')], [words('c'), []]] },
        { type: 'code', spans: words('x'), language: 'js' },
        { type: 'code', spans: words('y') },
      ],
    });
  });

  it.each(['javascript:alert(1)', 'data:image/png;base64,x', 'file:///etc/passwd', 'mailto:a@b.test', 'chrome-extension://abc/x.png'])(
    'never asks for a picture at %s',
    (src) => expect(checkPage({ blocks: [{ type: 'picture', src }] })).toBeNull(),
  );

  it('refuses a page over the limits, and an image block that names stored bytes', () => {
    const row = [words('x')];
    expect(checkPage({ blocks: [{ type: 'table', rows: Array.from({ length: 5_001 }, () => row) }] })).toBeNull();
    expect(checkPage({ blocks: [{ type: 'table', rows: [Array.from({ length: 51 }, () => words('x'))] }] })).toBeNull();
    expect(checkPage({ blocks: Array.from({ length: 11 }, () => ({ type: 'paragraph', spans: words('x'.repeat(99_999)) })) })).toBeNull();
    expect(checkPage({ blocks: [{ type: 'image', picture: 'kept', alt: '' }] })).toBeNull();
  });
});
