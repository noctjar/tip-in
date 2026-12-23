import 'fake-indexeddb/auto';
import { beforeEach, expect, it, vi } from 'vitest';
import { clearPictures, keepOriginal, keepPreview, prunePictures, readOriginal, readPreview } from './pictures';

const blob = () => new Blob(['x'], { type: 'image/png' });
beforeEach(clearPictures);

it('drops only old pictures that nothing names', async () => {
  const now = Date.now();
  vi.spyOn(Date, 'now').mockReturnValue(now - 2 * 60 * 60_000);
  const [used, unused] = [await keepOriginal(blob()), await keepOriginal(blob())];
  await keepPreview('gone', blob());
  vi.mocked(Date.now).mockReturnValue(now);
  // The panel stores a dropped picture just before the worker learns of it.
  const fresh = await keepOriginal(blob());

  await prunePictures(new Set([used]), new Set());
  expect(await readOriginal(used)).not.toBeNull();
  expect(await readOriginal(fresh)).not.toBeNull();
  expect(await readOriginal(unused)).toBeNull();
  expect(await readPreview('gone')).toBeNull();
  vi.restoreAllMocks();
});
