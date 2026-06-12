// URL guard for the `fetch` step.
//
// On the public SaaS this blocked private/loopback targets (SSRF). Self-hosted is
// different: the hub runs INSIDE the customer's network and is meant to reach their
// own internal sites (localhost, 10.x, 192.168.x). So the private-address block is
// OFF by default and only enabled when `restrictPrivate: true` is passed.

import { isIP } from 'net';
import { lookup } from 'dns/promises';

export function isPrivateIp(ip) {
  if (ip.startsWith('::ffff:')) ip = ip.slice(7);
  if (isIP(ip) === 4) {
    const [a, b] = ip.split('.').map(Number);
    return a === 0 || a === 10 || a === 127 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168);
  }
  const low = ip.toLowerCase();
  return low === '::' || low === '::1' ||
    low.startsWith('fc') || low.startsWith('fd') ||
    low.startsWith('fe8') || low.startsWith('fe9') || low.startsWith('fea') || low.startsWith('feb');
}

export async function assertAllowedUrl(urlStr, { restrictPrivate = false } = {}) {
  let url;
  try { url = new URL(urlStr); } catch { throw new Error(`fetch step: invalid URL "${urlStr}"`); }
  if (!['http:', 'https:'].includes(url.protocol)) throw new Error('fetch step: URL must be http or https.');
  if (!restrictPrivate) return url;

  const addrs = isIP(url.hostname)
    ? [{ address: url.hostname }]
    : await lookup(url.hostname, { all: true })
        .catch(() => { throw new Error(`fetch step: cannot resolve host "${url.hostname}"`); });
  if (addrs.some(a => isPrivateIp(a.address)))
    throw new Error('fetch step: URL resolves to a private address (restrictPrivate is on).');
  return url;
}
