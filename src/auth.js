// API-key auth. The key is presented as a Bearer token or x-api-key header and
// checked, in constant time, against the single stored hash. There is no network
// call anywhere — verification is entirely local.

import { verifyKey } from './key.js';
import { getConfig } from './db.js';

export function presentedKey(req) {
  const auth = req.get('authorization');
  if (auth?.startsWith('Bearer ')) return auth.slice(7);
  return req.get('x-api-key') || null;
}

export function requireKey(db) {
  return (req, res, next) => {
    const cfg = getConfig(db);
    if (!cfg) return res.status(503).json({ error: 'Not initialised. Run `bruncsoft-connect init` first.' });
    if (!verifyKey(presentedKey(req), cfg.key_hash))
      return res.status(401).json({ error: 'Invalid or missing API key.' });
    next();
  };
}
