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

  // The DB holds the key hash — keep it owner-only. Best effort (no-op on Windows).
  try { chmodSync(path, 0o600); } catch { /* ignore */ }

  return db;
}

export function getConfig(db) {
  return db.prepare('SELECT * FROM config WHERE id = 1').get();
}

// Insert or replace the single key row (used by init and key:rotate).
export function setKey(db, hash, prefix) {
  if (getConfig(db)) {
    db.prepare("UPDATE config SET key_hash = ?, key_prefix = ?, rotated_at = datetime('now') WHERE id = 1")
      .run(hash, prefix);
  } else {
    db.prepare('INSERT INTO config (id, key_hash, key_prefix) VALUES (1, ?, ?)').run(hash, prefix);
  }
}
