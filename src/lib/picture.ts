export const MAX_PICTURE = 25_000_000;

const PREVIEW_WIDTH = 720;
const PREVIEW_HEIGHT = 1200;
const MAX_DRAWING_PREVIEW = 300_000;

/** Goes by the bytes, since a page can call anything a picture. */
export function checkPicture(bytes: Uint8Array<ArrayBuffer>): Blob | null {
  if (bytes.length === 0 || bytes.length > MAX_PICTURE) return null;
  const type = typeOf(bytes);
  return type ? new Blob([bytes], { type }) : null;
}

function typeOf(bytes: Uint8Array): string | null {
  const head = String.fromCharCode(...bytes.subarray(0, 16));
  if (head.startsWith('\x89PNG\r\n\x1a\n')) return 'image/png';
  if (head.startsWith('\xff\xd8\xff')) return 'image/jpeg';
  if (/^GIF8[79]a/.test(head)) return 'image/gif';
  if (/^RIFF[^]{4}WEBP/.test(head)) return 'image/webp';
  if (/^[^]{4}ftypavi[fs]/.test(head)) return 'image/avif';
  const text = new TextDecoder().decode(bytes.subarray(0, 2048)).trimStart();
  return /^(<\?xml|<!--|<!doctype svg|<svg)/i.test(text) && /<svg[\s>]/i.test(text) ? 'image/svg+xml' : null;
}

export function bytesOf(dataUrl: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(atob(dataUrl.slice(dataUrl.indexOf(',') + 1)), (char) => char.charCodeAt(0));
}

/** A small copy for the shelf. Throws when the picture cannot be drawn. */
export async function previewOf(picture: Blob): Promise<Blob | null> {
  // A worker cannot draw these. The panel can, and as an image they run nothing.
  if (picture.type === 'image/svg+xml') return picture.size <= MAX_DRAWING_PREVIEW ? picture : null;
  const bitmap = await createImageBitmap(picture);
  const scale = Math.min(1, PREVIEW_WIDTH / bitmap.width);
  const height = Math.min(PREVIEW_HEIGHT, Math.max(1, Math.round(bitmap.height * scale)));
  return draw(bitmap, { x: 0, y: 0, width: bitmap.width, height: height / scale }, scale, 'image/webp');
}

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Cuts a box, measured in page pixels, out of a picture of the whole view. */
export async function crop(view: Blob, box: Box, viewWidth: number): Promise<Blob> {
  const bitmap = await createImageBitmap(view);
  const sharpness = bitmap.width / viewWidth;
  const { x, y, width, height } = box;
  return draw(
    bitmap,
    { x: x * sharpness, y: y * sharpness, width: width * sharpness, height: height * sharpness },
    1,
    'image/png',
  );
}

async function draw(bitmap: ImageBitmap, from: Box, scale: number, type: string): Promise<Blob> {
  const width = Math.max(1, Math.round(from.width * scale));
  const height = Math.max(1, Math.round(from.height * scale));
  const canvas = new OffscreenCanvas(width, height);
  const context = canvas.getContext('2d');
  if (!context) throw new Error('No canvas to draw on');
  context.drawImage(bitmap, from.x, from.y, from.width, from.height, 0, 0, width, height);
  bitmap.close();
  return canvas.convertToBlob({ type, quality: 0.82 });
}
