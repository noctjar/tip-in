import type { Box } from './picture';

/**
 * These run inside the web page. Chrome sends each one over as text, so they
 * may use nothing from outside their own body.
 */

/**
 * Reads a picture with the page's own access, never the extension's. A drag can
 * name any address, so a dropped one is read only if this page already shows it.
 */
export async function readPictureInPage(
  src: string,
  max: number,
  dropped: boolean,
): Promise<{ alt: string; data?: string; tooLarge?: true }> {
  const shown = [...document.querySelectorAll('img')].find((image) => image.currentSrc === src || image.src === src);
  const alt = shown?.alt ?? '';
  if (dropped && !shown) return { alt };
  // The copy Chrome holds may lack the header that lets us read it, so ask again.
  for (const cache of ['default', 'reload'] as const) {
    try {
      const response = await fetch(src, { cache, signal: AbortSignal.timeout(8_000) });
      if (!response.ok) return { alt };
      const blob = await response.blob();
      if (blob.size > max) return { alt, tooLarge: true };
      const reader = new FileReader();
      const data = await new Promise<string>((resolve, reject) => {
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(blob);
      });
      return { alt, data };
    } catch {
      // Expected when the site does not share its pictures. We crop the screen then.
    }
  }
  return { alt };
}

/** Where the picture is on screen, without the parts scrolled out of view. */
export function findPictureInPage(src: string): { box: Box; viewWidth: number } | null {
  const seen = [...document.querySelectorAll<HTMLImageElement>('img, input[type=image]')]
    .filter((image) => image.currentSrc === src || image.src === src)
    .flatMap((image) => {
      let { left, top, right, bottom } = image.getBoundingClientRect();
      let view: Window = window;
      for (;;) {
        left = Math.max(left, 0);
        top = Math.max(top, 0);
        right = Math.min(right, view.innerWidth);
        bottom = Math.min(bottom, view.innerHeight);
        if (view === view.top) break;
        // Null when the frame belongs to another site. Then we cannot tell where it is.
        const frame = view.frameElement;
        if (!frame) return [];
        const at = frame.getBoundingClientRect();
        left += at.left + frame.clientLeft;
        right += at.left + frame.clientLeft;
        top += at.top + frame.clientTop;
        bottom += at.top + frame.clientTop;
        view = view.parent;
      }
      const box = { x: left, y: top, width: right - left, height: bottom - top };
      return box.width >= 8 && box.height >= 8 ? [{ box, viewWidth: view.innerWidth }] : [];
    });
  return seen.sort((a, b) => b.box.width * b.box.height - a.box.width * a.box.height)[0] ?? null;
}
