// @vitest-environment happy-dom
import { expect, test } from 'vitest';
import { readDrop } from './drop';

const file = (name: string, type = 'image/png') => new File(['x'], name, { type });
function heavy(size: number): File {
  const made = file('heavy.png');
  Object.defineProperty(made, 'size', { value: size });
  return made;
}
const read = (files: File[], html = '', text = '') =>
  readDrop({
    files: files as unknown as FileList,
    getData: (type) => ({ 'text/html': html, 'text/plain': text })[type] ?? '',
  });

test('a picture dragged from a page brings its bytes and its alt text', () => {
  const picture = file('fern.png');
  expect(read([picture], '<meta charset="utf-8"><img alt=" A fern " src="https://a.example/fern.png">')).toEqual({
    kind: 'files', alt: 'A fern', files: [picture], leftOut: '',
  });
});

test('alt text is not guessed when the HTML holds two pictures', () => {
  expect(read([file('a.png')], '<img alt="one" src="a"><img alt="two" src="b">')).toMatchObject({ alt: '' });
});

test('a lone picture without its bytes is saved by address', () => {
  for (const url of ['https://a.example/fern.png', 'data:image/png;base64,AA==', 'blob:https://a.example/1']) {
    expect(read([], `<a href="https://a.example"><img alt="Fern" src="${url}"></a>`)).toEqual({ kind: 'link', alt: 'Fern', url });
  }
  // Chrome names the file by its address, so one without a type falls back too.
  expect(read([file('fern', '')], '<img src="https://a.example/fern">')).toMatchObject({ kind: 'link' });
});

test('an address that cannot be used, or a picture among words, is read as text', () => {
  for (const html of ['<img src="javascript:alert(1)">', '<img src="/fern.png">', '<img src="file:///etc/fern.png">']) {
    expect(read([], html, 'words')).toMatchObject({ kind: 'text' });
  }
  expect(read([], '<p>A fern <img src="https://a.example/fern.png"></p>')).toMatchObject({ kind: 'text' });
});

test('files that are not pictures are named as the reason', () => {
  expect(read([file('a.pdf', 'application/pdf')])).toMatchObject({ files: [], leftOut: expect.stringContaining('Only pictures and text') });
  const picture = file('a.png');
  expect(read([file('a.pdf', 'application/pdf'), picture])).toMatchObject({
    files: [picture], leftOut: 'Files that are not pictures were left out.',
  });
});

test('refuses more than 25 MB and takes exactly that', () => {
  expect(read([heavy(25_000_001)])).toMatchObject({ files: [], leftOut: expect.stringContaining('25 MB') });
  expect(read([heavy(25_000_000)])).toMatchObject({ files: [{ name: 'heavy.png' }], leftOut: '' });
});

test('takes the first ten pictures in order and says so', () => {
  const many = Array.from({ length: 12 }, (_, i) => file(`${i}.png`));
  expect(read(many)).toMatchObject({ files: many.slice(0, 10), leftOut: expect.stringContaining('first 10') });
});
