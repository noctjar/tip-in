import { useEffect, useState } from 'preact/hooks';
import { findServer } from '@/lib/leafen/auth';
import { ServerAddressError, serverAddressCandidates, type ServerAddress } from '@/lib/server-address';
import { problemText } from '@/ui/bridge';

export type Search =
  | { kind: 'idle' | 'looking' | 'missing' }
  | { kind: 'found'; server: ServerAddress }
  | { kind: 'bad'; reason: string };

const REASONS: Record<ServerAddressError['reason'], string> = {
  invalid: 'That is not a web address yet. Copy it from the top of the browser while Leafen is open.',
  'has-login': 'This address has a name or password in it. Remove the part before the @ sign.',
  'public-http':
    'This address starts with http and is on the open internet, so anyone on the way could read your notes. Use its https address.',
};

const TYPING_PAUSE = 400;

/** Looks for Leafen at the address while the person types. */
export function useServer(address: string): Search {
  const [search, setSearch] = useState<Search>({ kind: 'idle' });
  useEffect(() => {
    if (!address.trim()) {
      setSearch({ kind: 'idle' });
      return;
    }
    setSearch({ kind: 'looking' });
    const abort = new AbortController();
    const timer = setTimeout(async () => {
      let next: Search;
      try {
        const server = await findServer(serverAddressCandidates(address), abort.signal);
        next = server ? { kind: 'found', server } : { kind: 'missing' };
      } catch (error) {
        const reason = error instanceof ServerAddressError ? REASONS[error.reason] : problemText(error);
        next = { kind: 'bad', reason };
      }
      if (!abort.signal.aborted) setSearch(next);
    }, TYPING_PAUSE);
    return () => {
      clearTimeout(timer);
      abort.abort();
    };
  }, [address]);
  return search;
}
