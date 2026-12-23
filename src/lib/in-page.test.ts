// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest';
import { readPictureInPage } from './in-page';

const SHOWN = 'https://a.test/cat.png';
afterEach(() => vi.unstubAllGlobals());

it('reads a dropped address only when the page already shows it', async () => {
  const fetched = vi.fn(async () => new Response(new Blob(['x'], { type: 'image/png' })));
  vi.stubGlobal('fetch', fetched);
  document.body.innerHTML = `<img src="${SHOWN}" alt="Cat">`;

  expect(await readPictureInPage('https://a.test/account/scan.png', 100, true)).toEqual({ alt: '' });
  expect(fetched).not.toHaveBeenCalled();

  expect(await readPictureInPage(SHOWN, 100, true)).toMatchObject({ alt: 'Cat', data: expect.any(String) });
  expect(await readPictureInPage(SHOWN, 0, false)).toEqual({ alt: 'Cat', tooLarge: true });
});
