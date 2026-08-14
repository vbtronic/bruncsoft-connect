// Local SQLite store. Everything lives on the customer's own machine.
// Schema mirrors the conventions of the main Bruncsoft app (server/db.js):
// CREATE IF NOT EXISTS, UNIQUE slugs, FK cascade, foreign_keys ON, WAL.

import Database from 'better-sqlite3';
import { mkdirSync, chmodSync } from 'fs';
import { join } from 'path';

export function openDb(dataDir) {
  mkdirSync(dataDir, { recursive: true });
  const path = join(dataDir, 'connect.db');
  const db = new Database(path);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');

  db.exec(`
    CREATE TABLE IF NOT EXISTS config (
      id          INTEGER PRIMARY KEY CHECK (id = 1),
      key_hash    TEXT NOT NULL,
      key_prefix  TEXT NOT NULL,
      created_at  DATETIME DEFAULT CURRENT_TIMESTAMP,
      rotated_at  DATETIME
    );

    CREATE TABLE IF NOT EXISTS sites (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      slug        TEXT NOT NULL UNIQUE,
      name        TEXT NOT NULL,
      base_url    TEXT,
      created_at  DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    -- One key per connected site, minted by this hub. Only the hash is stored, so a
    -- stolen database yields no working key. A site's key is revoked on its own and
    -- rotated on its own; sites never share one.
    CREATE TABLE IF NOT EXISTS site_keys (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      site_id      INTEGER NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
      key_hash     TEXT NOT NULL UNIQUE,
      key_prefix   TEXT NOT NULL,
      created_at   DATETIME DEFAULT CURRENT_TIMESTAMP,
      last_used_at DATETIME,
      revoked_at   DATETIME
    );

    CREATE INDEX IF NOT EXISTS idx_site_keys_site ON site_keys(site_id, revoked_at);

    CREATE TABLE IF NOT EXISTS connections (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      slug        TEXT NOT NULL UNIQUE,
      name        TEXT NOT NULL,
      steps       TEXT NOT NULL,
      created_at  DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS runs (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      connection_id INTEGER NOT NULL REFERENCES connections(id) ON DELETE CASCADE,
      status        TEXT NOT NULL CHECK(status IN ('ok','error')),
      input         TEXT,
      result        TEXT,
      error         TEXT,
      duration_ms   INTEGER,
      created_at    DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE INDEX IF NOT EXISTS idx_runs_connection ON runs(connection_id, id DESC);
  `);

  // Added after 0.1.0: which site pushed the run. Existing installs have the table
  // already, so CREATE IF NOT EXISTS above would not add the column.
  const runCols = db.prepare('PRAGMA table_info(runs)').all().map(c => c.name);
  if (!runCols.includes('site_id')) db.exec('ALTER TABLE runs ADD COLUMN site_id INTEGER');

  // The DB holds the key hash — keep it owner-only. Best effort (no-op on Windows).
  try { chmodSync(path, 0o600); } catch { /* ignore */ }

  return db;
}

export function getConfig(db) {
  return db.prepare('SELECT * FROM config WHERE id = 1').get();
}

// Insert or replace the single admin key row (used by init and key:rotate).
export function setKey(db, hash, prefix) {
  if (getConfig(db)) {
    db.prepare("UPDATE config SET key_hash = ?, key_prefix = ?, rotated_at = datetime('now') WHERE id = 1")
      .run(hash, prefix);
  } else {
    db.prepare('INSERT INTO config (id, key_hash, key_prefix) VALUES (1, ?, ?)').run(hash, prefix);
  }
}

// ── Per-site keys ────────────────────────────────────────────────────────────
// The customer's own hub issues them — still no network call to anyone, least of all
// to us. A site never chooses its own key. Issuing a new one retires the site's
// previous key in the same transaction, so a site always has exactly one key that
// works and rotation can never leave two live secrets behind.
export const revokeSiteKeys = (db, siteId) =>
  db.prepare("UPDATE site_keys SET revoked_at = datetime('now') WHERE site_id = ? AND revoked_at IS NULL")
    .run(siteId).changes;

export function setSiteKey(db, siteId, hash, prefix) {
  const tx = db.transaction(() => {
    revokeSiteKeys(db, siteId);
    db.prepare('INSERT INTO site_keys (site_id, key_hash, key_prefix) VALUES (?, ?, ?)')
      .run(siteId, hash, prefix);
  });
  tx();
}

// The active key row for a site (or undefined) — never the key itself.
export const activeSiteKey = (db, siteId) =>
  db.prepare('SELECT key_prefix, created_at, last_used_at FROM site_keys WHERE site_id = ? AND revoked_at IS NULL')
    .get(siteId);

// Resolve a presented key hash to the site that holds it. Looking up by hash is an
// index hit rather than a comparison loop: the stored value is already a SHA-256 of
// a 512-bit secret, so an attacker who cannot produce the hash learns nothing from
// how long the lookup took.
export const siteByKeyHash = (db, hash) =>
  db.prepare(`SELECT k.id AS key_id, s.id AS site_id, s.slug, s.name
              FROM site_keys k JOIN sites s ON s.id = k.site_id
              WHERE k.key_hash = ? AND k.revoked_at IS NULL`).get(hash);

export const touchSiteKey = (db, keyId) =>
  db.prepare("UPDATE site_keys SET last_used_at = datetime('now') WHERE id = ?").run(keyId);
