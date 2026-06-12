// API key: generation, hashing, and verification.
//
// Uniqueness is guaranteed by entropy, not by any central registry. A key carries
// 512 bits of CSPRNG randomness — the chance of two installs ever colliding is far
// below 1e-12. Nothing about a key is ever sent to or verified by Bruncsoft; the
// only place a key is checked is the install that minted it.

import { randomBytes, createHash, timingSafeEqual } from 'crypto';

const PREFIX        = 'bsc_';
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

// Mint a fresh key: prefix + base64url(random ++ checksum).
export function generateKey() {
  const random = randomBytes(RANDOM_BYTES);
  const checksum = sha256(random).subarray(0, CHECKSUM_BYTES);
  return PREFIX + b64url(Buffer.concat([random, checksum]));
}

// SHA-256 hex of the full key string — this (never the key) is what we persist.
export function keyHash(key) {
  return sha256(key).toString('hex');
}

// A short, non-secret label safe to show in logs/UI (e.g. "bsc_Ab12Cd…").
export function keyPrefix(key) {
  return key.slice(0, PREFIX.length + 6) + '…';
}

// Offline structural check: right prefix, right length, embedded checksum matches.
// Rejects garbage and typos without touching the database.
export function looksValid(key) {
  if (typeof key !== 'string' || !key.startsWith(PREFIX)) return false;
  let buf;
  try { buf = b64urlDecode(key.slice(PREFIX.length)); } catch { return false; }
  if (buf.length !== RANDOM_BYTES + CHECKSUM_BYTES) return false;
  const random = buf.subarray(0, RANDOM_BYTES);
  const got    = buf.subarray(RANDOM_BYTES);
  const want   = sha256(random).subarray(0, CHECKSUM_BYTES);
  return timingSafeEqual(got, want);
}

// Constant-time verification against a stored SHA-256 hex hash.
export function verifyKey(key, storedHashHex) {
  if (!looksValid(key) || typeof storedHashHex !== 'string') return false;
  const got = sha256(key);
  let want;
  try { want = Buffer.from(storedHashHex, 'hex'); } catch { return false; }
  if (want.length !== got.length) return false;
  return timingSafeEqual(got, want);
}
