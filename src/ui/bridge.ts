import { useEffect, useState } from 'preact/hooks';
import { browser } from 'wxt/browser';
import { Problem } from '@/lib/problem';
import type { Replies, Reply, Request, View } from '@/lib/view';

/** Asks the worker. Every failure comes back as a Problem that is safe to show. */
export async function send<T extends Request['type']>(
  request: Extract<Request, { type: T }>,
): Promise<Replies[T]> {
  let reply: Reply<Replies[T]> | undefined;
  try {
    reply = await browser.runtime.sendMessage(request);
  } catch (cause) {
    throw Object.assign(new Problem('Tip-In did not answer. Close this and open it again.'), { cause });
  }
  if (!reply) throw new Problem('Tip-In did not answer. Close this and open it again.');
  if (!reply.ok) throw new Problem(reply.problem, reply.signedOut);
  return reply.value;
}

export function problemText(error: unknown): string {
  return error instanceof Problem ? error.message : 'Something went wrong. Try again.';
}

// Named one by one: the sign-in keys live in the same storage area.
const KEYS: (keyof View)[] = ['account', 'place', 'tiles', 'notice', 'asking', 'pagesGo', 'placeMissing'];

async function readView(): Promise<View> {
  const stored = await browser.storage.local.get<Partial<View>>(KEYS);
  return {
    account: stored.account ?? null,
    place: stored.place ?? null,
    tiles: stored.tiles ?? [],
    notice: stored.notice ?? null,
    asking: stored.asking ?? [],
    pagesGo: stored.pagesGo ?? 'own',
    placeMissing: stored.placeMissing ?? null,
  };
}

/** Null until the first read is done. */
export function useView(): View | null {
  const [view, setView] = useState<View | null>(null);
  useEffect(() => {
    let live = true;
    const refresh = async () => {
      const next = await readView();
      if (live) setView(next);
    };
    const onChanged = (changes: Record<string, unknown>, area: string) => {
      if (area === 'local' && KEYS.some((key) => key in changes)) void refresh();
    };
    browser.storage.onChanged.addListener(onChanged);
    void refresh();
    return () => {
      live = false;
      browser.storage.onChanged.removeListener(onChanged);
    };
  }, []);
  return view;
}
