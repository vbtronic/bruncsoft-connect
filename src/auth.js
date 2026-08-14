// API-key auth. The key is presented as a Bearer token or x-api-key header and
// checked against a stored hash. There is no network call anywhere — verification
// happens entirely inside the customer's own install.
//
// Two kinds of key resolve to two kinds of caller (`req.actor`):
//   admin (bsc_)  — the install's own key: manages sites, connections and keys.
//   site  (bscs_) — issued by this hub to one connected site: may push into a
//                   connection and read its latest result, nothing more.
// Separating them is the point: every site holds a different secret, so one leaked
// key names exactly one site, is revoked on its own, and cannot mint another key.

import { verifyKey, keyHash, looksValid } from './key.js';
import { getConfig, siteByKeyHash, touchSiteKey } from './db.js';

export function presentedKey(req) {
  const auth = req.get('authorization');
  if (auth?.startsWith('Bearer ')) return auth.slice(7);
  return req.get('x-api-key') || null;
}

// Resolve a presented site key to its site, or null. The structural check runs
// first, so garbage never reaches the database.
function resolveSite(db, key) {
  if (!looksValid(key, 'site')) return null;
  const row = siteByKeyHash(db, keyHash(key));
  if (!row) return null;
  touchSiteKey(db, row.key_id);
  return { type: 'site', siteId: row.site_id, slug: row.slug, name: row.name };
}

export function requireKey(db) {
  return (req, res, next) => {
    const cfg = getConfig(db);
    if (!cfg) return res.status(503).json({ error: 'Not initialised. Run `bruncsoft-connect init` first.' });

    const key = presentedKey(req);
    if (verifyKey(key, cfg.key_hash, 'admin')) { req.actor = { type: 'admin' }; return next(); }

    const site = resolveSite(db, key);
    if (site) { req.actor = site; return next(); }

    return res.status(401).json({ error: 'Invalid or missing API key.' });
  };
}

// Management endpoints are the admin key's alone. A site key that wanders into one
// gets 403, not 401 — it is a valid key being used beyond what it is for.
export function requireAdmin(req, res, next) {
  if (req.actor?.type === 'admin') return next();
  return res.status(403).json({
    error: 'This endpoint needs the admin key. A site key may only run connections.',
  });
}
