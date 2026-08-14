// Sites — the endpoints you connect through the hub. A site is a named target
// (optionally with a base_url) that connections reference in fetch steps, and it
// is also an identity: registering one mints that site its own API key.
//
// The key is returned exactly once, at the moment it is issued. We store only its
// SHA-256, so it cannot be shown again — losing it means rotating it.

import { Router } from 'express';
import { slugify, uniqueSlug } from '../util.js';
import { generateKey, keyHash, keyPrefix } from '../key.js';
import { setSiteKey, revokeSiteKeys, activeSiteKey } from '../db.js';

export function sitesRouter(db) {
  const r = Router();

  // Mint a key for a site and hand back the plaintext — the only time it exists
  // outside the caller's own storage.
  function issue(siteId) {
    const key = generateKey('site');
    setSiteKey(db, siteId, keyHash(key), keyPrefix(key));
    return key;
  }

  const bySlug = slug => db.prepare('SELECT id, slug, name FROM sites WHERE slug = ?').get(slug);

  r.get('/', (_req, res) => {
    const sites = db.prepare('SELECT id, slug, name, base_url, created_at FROM sites ORDER BY id DESC').all();
    res.json(sites.map(({ id, ...s }) => {
      const key = activeSiteKey(db, id);
      return {
        ...s,
        // Never the key: a label, when it was issued, and whether it has been used.
        key: key ? { prefix: key.key_prefix, created_at: key.created_at, last_used_at: key.last_used_at } : null,
      };
    }));
  });

  r.post('/', (req, res) => {
    const { name, base_url } = req.body ?? {};
    if (typeof name !== 'string' || !name.trim()) return res.status(400).json({ error: 'name is required.' });
    if (name.trim().length > 80) return res.status(400).json({ error: 'Name too long (max 80 chars).' });
    if (base_url !== undefined && base_url !== null) {
      if (typeof base_url !== 'string') return res.status(400).json({ error: 'base_url must be a string.' });
      try { const u = new URL(base_url); if (!['http:', 'https:'].includes(u.protocol)) throw 0; }
      catch { return res.status(400).json({ error: 'base_url must be an http(s) URL.' }); }
    }

    const slug = uniqueSlug(db, 'sites', slugify(name));
    const info = db.prepare('INSERT INTO sites (slug, name, base_url) VALUES (?, ?, ?)')
      .run(slug, name.trim(), base_url?.trim() || null);
    const key = issue(info.lastInsertRowid);
    res.status(201).json({
      ok: true, slug, name: name.trim(), base_url: base_url?.trim() || null,
      key,
      note: 'This key is shown once and belongs to this site alone. Store it now — we keep only its hash.',
    });
  });

  // Rotate: the old key stops working the moment the new one is issued.
  r.post('/:slug/key', (req, res) => {
    const site = bySlug(req.params.slug);
    if (!site) return res.status(404).json({ error: 'Site not found.' });
    const key = issue(site.id);
    res.status(201).json({
      ok: true, site: site.slug, key,
      note: 'The previous key for this site was revoked. This one is shown once.',
    });
  });

  // Revoke without issuing a replacement — the site loses access until rotated.
  r.delete('/:slug/key', (req, res) => {
    const site = bySlug(req.params.slug);
    if (!site) return res.status(404).json({ error: 'Site not found.' });
    const revoked = revokeSiteKeys(db, site.id);
    if (!revoked) return res.status(404).json({ error: 'That site has no active key.' });
    res.json({ ok: true, site: site.slug, revoked });
  });

  r.delete('/:slug', (req, res) => {
    const info = db.prepare('DELETE FROM sites WHERE slug = ?').run(req.params.slug);
    if (!info.changes) return res.status(404).json({ error: 'Site not found.' });
    res.json({ ok: true }); // site_keys rows go with it (FK cascade)
  });

  return r;
}
