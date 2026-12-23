import { expect, it } from 'vitest';
import { bytesOf, checkPicture, MAX_PICTURE } from './picture';

const raw = (text: string) => Uint8Array.from(text, (char) => char.charCodeAt(0));

it.each([
  ['\x89PNG\r\n\x1a\nrest', 'image/png'],
  ['\xff\xd8\xff\xe0rest', 'image/jpeg'],
  ['GIF89arest', 'image/gif'],
  ['RIFF\x01\x02\x03\x04WEBPVP8 ', 'image/webp'],
  ['\0\0\0\x20ftypavif', 'image/avif'],
  ['\n<?xml version="1.0"?><svg xmlns="x"/>', 'image/svg+xml'],
])('knows %j by its bytes', (bytes, type) => {
  expect(checkPicture(raw(bytes))?.type).toBe(type);
});

it.each(['', '<!doctype html><svg></svg>', '<html><img></html>', '<?xml version="1.0"?><feed/>', '%PDF-1.7', 'GIF', 'MZ'])(
  'refuses %j',
  (bytes) => expect(checkPicture(raw(bytes))).toBeNull(),
);

it('refuses a picture over the limit', () => {
  const bytes = new Uint8Array(MAX_PICTURE + 1);
  bytes.set(raw('GIF89a'));
  expect(checkPicture(bytes)).toBeNull();
});

it('reads the bytes of a data address', () => {
  expect([...bytesOf('data:image/png;base64,AAH/')]).toEqual([0, 1, 255]);
});
