// API keys: generation, hashing, and verification.
//
// Uniqueness is guaranteed by entropy, not by any central registry. A key carries
// 512 bits of CSPRNG randomness — the chance of two installs ever colliding is far
// below 1e-12. Nothing about a key is ever sent to or verified by Bruncsoft; the
// only place a key is checked is the install that minted it.
//
// There are two KINDS of key, and they are told apart by their prefix:
//   admin  bsc_   — one per install. Manages sites and connections, mints site keys.
//   site   bscs_  — one per connected site, issued by the hub. Can only run
//                   connections; it cannot create a site, a connection, or a key.
// Every site therefore holds a different secret: a leaked key names exactly one
// site, is revocable on its own, and cannot be used to mint another.

import { randomBytes, createHash, timingSafeEqual } from 'crypto';

export const PREFIXES = { admin: 'bsc_', site: 'bscs_' };
const RANDOM_BYTES  = 64; // 512 bits of entropy
const CHECKSUM_BYTES = 4; // self-validating tail — catches typos offline

function b64url(buf) {
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function b64urlDecode(str) {
  return Buffer.from(str.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
}

function sha256(input) {
  return createHash('sha256').update(input).digest();
}

// Which kind of key is this, by prefix alone? Returns 'admin', 'site' or null.
// 'bscs_' does not start with 'bsc_' (position 3 is 's', not '_'), so the two
// prefixes cannot be confused for one another.
export function keyKind(key) {
  if (typeof key !== 'string') return null;
  for (const [kind, prefix] of Object.entries(PREFIXES)) if (key.startsWith(prefix)) return kind;
  return null;
}

// Mint a fresh key of the given kind: prefix + base64url(random ++ checksum).
export function generateKey(kind = 'admin') {
  const prefix = PREFIXES[kind];
  if (!prefix) throw new Error(`Unknown key kind: ${kind}`);
  const random = randomBytes(RANDOM_BYTES);
  const checksum = sha256(random).subarray(0, CHECKSUM_BYTES);
  return prefix + b64url(Buffer.concat([random, checksum]));
}

// SHA-256 hex of the full key string — this (never the key) is what we persist.
export function keyHash(key) {
  return sha256(key).toString('hex');
}

// A short, non-secret label safe to show in logs/UI (e.g. "bsc_Ab12Cd…").
export function keyPrefix(key) {
  const prefix = PREFIXES[keyKind(key)] ?? '';
  return key.slice(0, prefix.length + 6) + '…';
}

// Offline structural check: known prefix, right length, embedded checksum matches.
// Rejects garbage and typos without touching the database. Pass `kind` to demand
// one particular kind — an admin key must not pass where a site key is expected.
export function looksValid(key, kind = null) {
  const actual = keyKind(key);
  if (!actual || (kind && actual !== kind)) return false;
  let buf;
  try { buf = b64urlDecode(key.slice(PREFIXES[actual].length)); } catch { return false; }
  if (buf.length !== RANDOM_BYTES + CHECKSUM_BYTES) return false;
  const random = buf.subarray(0, RANDOM_BYTES);
  const got    = buf.subarray(RANDOM_BYTES);
  const want   = sha256(random).subarray(0, CHECKSUM_BYTES);
  return timingSafeEqual(got, want);
}

// Constant-time verification against a stored SHA-256 hex hash.
export function verifyKey(key, storedHashHex, kind = null) {
  if (!looksValid(key, kind) || typeof storedHashHex !== 'string') return false;
  const got = sha256(key);
  let want;
  try { want = Buffer.from(storedHashHex, 'hex'); } catch { return false; }
  if (want.length !== got.length) return false;
  return timingSafeEqual(got, want);
}
