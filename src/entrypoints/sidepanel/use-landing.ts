import { flushSync } from 'preact/compat';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { Tile } from '@/lib/view';

export const LARGE_FOR = 10_000;

export function glide(update: () => void) {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) update();
  else document.startViewTransition(() => flushSync(update));
}

/**
 * Whether the front tile is shown large: while it saves, while it has failed,
 * while its details are open or the person picked it, and for a moment after it lands. It
 * never shrinks under the pointer or focus, or while held.
 */
export function useLanding(tile: Tile | undefined, held: boolean, editing: boolean, picked: boolean) {
  const [largeId, setLargeId] = useState<string | null>(null);
  const card = useRef<HTMLElement>(null);
  const due = useRef(false);
  const holding = useRef(held);
  holding.current = held;
  const id = tile?.id;
  const status = tile?.status;
  const isLarge = id !== undefined && (editing || picked || id === largeId);

  function settle() {
    const inUse = holding.current || card.current?.matches(':hover') || card.current?.querySelector(':focus-visible');
    if (due.current && !inUse) {
      due.current = false;
      glide(() => setLargeId(null));
    }
  }

  useLayoutEffect(() => {
    if (!tile) return;
    if (editing || status !== 'saved' || Date.now() - tile.savedAt < LARGE_FOR) setLargeId(tile.id);
  }, [id, status, editing]);

  useEffect(() => {
    due.current = false;
    if (!isLarge || editing || status !== 'saved') return;
    const timer = setTimeout(() => {
      due.current = true;
      settle();
    }, LARGE_FOR);
    return () => clearTimeout(timer);
  }, [isLarge, id, status, editing]);

  useEffect(() => {
    if (!held) settle();
  }, [held]);

  // After focusout the old element still matches, so look again a moment later.
  return { isLarge, card, onLeave: () => setTimeout(settle), shrink: () => setLargeId(null) };
}
