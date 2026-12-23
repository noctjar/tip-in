/**
 * How a request to the server travels, judged from the address alone. Only
 * 'encrypted' and 'this-computer' are safe without a warning: with Tailscale
 * off, whoever runs the network can answer for a Tailscale or local name.
 */
export type Reach = 'encrypted' | 'this-computer' | 'tailscale' | 'local-network';

export interface ServerAddress {
  origin: string;
  reach: Reach;
}

export class ServerAddressError extends Error {
  constructor(readonly reason: 'invalid' | 'has-login' | 'public-http') {
    super(reason);
    this.name = 'ServerAddressError';
  }
}

const IPV4 = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/;

/** Where a plain http host is. Null means the open internet. */
function plainHttpReach(hostname: string): Exclude<Reach, 'encrypted'> | null {
  if (hostname === 'localhost' || hostname.endsWith('.localhost') || hostname === '[::1]') {
    return 'this-computer';
  }
  if (hostname.endsWith('.ts.net') || hostname.startsWith('[fd7a:115c:a1e0:')) return 'tailscale';

  const ip = IPV4.exec(hostname);
  if (ip) {
    const a = Number(ip[1]);
    const b = Number(ip[2]);
    if (a === 127) return 'this-computer';
    if (a === 100 && b >= 64 && b <= 127) return 'tailscale';
    if (a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)) {
      return 'local-network';
    }
    return null;
  }
  if (/^\[f[cd]/.test(hostname)) return 'local-network';
  if (hostname.startsWith('[')) return null;
  if (!hostname.includes('.') || /\.(local|lan|home|internal)$/.test(hostname)) {
    return 'local-network';
  }
  return null;
}

function fromUrl(url: URL): ServerAddress {
  if (url.username || url.password) throw new ServerAddressError('has-login');
  if (url.protocol === 'https:') return { origin: url.origin, reach: 'encrypted' };
  if (url.protocol !== 'http:') throw new ServerAddressError('invalid');
  const reach = plainHttpReach(url.hostname);
  if (!reach) throw new ServerAddressError('public-http');
  return { origin: url.origin, reach };
}

function parse(text: string): URL {
  try {
    return new URL(text);
  } catch {
    throw new ServerAddressError('invalid');
  }
}

/**
 * Turns what a person typed or pasted into the addresses to try, in order.
 * A page link works: only its origin is kept. A bare name is tried over https
 * first, so a server that offers it is never pinned to http. Only this computer
 * goes the other way, since nothing leaves it. Public names never try http.
 */
export function serverAddressCandidates(input: string): ServerAddress[] {
  const text = input.trim();
  if (!text || /\s/.test(text)) throw new ServerAddressError('invalid');
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) return [fromUrl(parse(text))];

  const secure = fromUrl(parse(`https://${text}`));
  const plainUrl = parse(`http://${text}`);
  const reach = plainHttpReach(plainUrl.hostname);
  if (!reach) return [secure];
  const plain = fromUrl(plainUrl);
  return reach === 'this-computer' ? [plain, secure] : [secure, plain];
}

/** Chrome grants access by host, so this covers every port on that host. */
export function hostPermission(origin: string): string {
  const { protocol, hostname } = new URL(origin);
  return `${protocol}//${hostname}/*`;
}
