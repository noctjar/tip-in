import { describe, expect, it } from 'vitest';
import { hostPermission, serverAddressCandidates } from './server-address';

const origins = (input: string) => serverAddressCandidates(input).map((a) => `${a.origin} ${a.reach}`);

describe('serverAddressCandidates', () => {
  it.each([
    ['https://docs.example.com/p/abc?x=1#y', ['https://docs.example.com encrypted']],
    ['docs.example.com', ['https://docs.example.com encrypted']],
    ['http://127.0.0.1:8093/', ['http://127.0.0.1:8093 this-computer']],
    ['http://leafen.tail1234.ts.net', ['http://leafen.tail1234.ts.net tailscale']],
    ['http://100.101.2.3:8090', ['http://100.101.2.3:8090 tailscale']],
    ['http://192.168.1.20:8090', ['http://192.168.1.20:8090 local-network']],
  ])('reads %s', (input, expected) => expect(origins(input)).toEqual(expected));

  it('tries this computer over http first, then https', () => {
    expect(origins('localhost:8090')).toEqual([
      'http://localhost:8090 this-computer',
      'https://localhost:8090 encrypted',
    ]);
  });

  it.each(['nas:8090', 'leafen.tail1234.ts.net'])('tries %s over https first', (input) => {
    expect(serverAddressCandidates(input).map((a) => new URL(a.origin).protocol)).toEqual([
      'https:',
      'http:',
    ]);
  });

  it.each([
    ['http://docs.example.com', 'public-http'],
    ['http://8.8.8.8:8090', 'public-http'],
    ['http://100.128.0.1', 'public-http'],
    ['http://172.32.0.1', 'public-http'],
    // Lookalikes and number tricks must not pass as local.
    ['http://localhost.evil.com', 'public-http'],
    ['http://ts.net.evil.com', 'public-http'],
    ['http://134744072', 'public-http'],
    ['http://[2001:db8::1]', 'public-http'],
    ['https://me:secret@docs.example.com', 'has-login'],
    ['javascript://docs.example.com', 'invalid'],
    ['two words', 'invalid'],
    ['', 'invalid'],
  ])('refuses %s', (input, reason) => {
    expect(() => serverAddressCandidates(input)).toThrow(expect.objectContaining({ reason }));
  });
});

it('asks for the one host only', () => {
  expect(hostPermission('http://127.0.0.1:8093')).toBe('http://127.0.0.1/*');
});
