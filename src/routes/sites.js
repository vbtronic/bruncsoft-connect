// Sites — the endpoints you connect through the hub. A site is just a named
// target (optionally with a base_url); connections reference them in fetch steps.

import { Router } from 'express';
import { slugify, uniqueSlug } from '../util.js';

export function sitesRouter(db) {
  const r = Router();

  r.get('/', (_req, res) => {
    res.json(db.prepare('SELECT slug, name, base_url, created_at FROM sites ORDER BY id DESC').all());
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
    db.prepare('INSERT INTO sites (slug, name, base_url) VALUES (?, ?, ?)')
      .run(slug, name.trim(), base_url?.trim() || null);
    res.status(201).json({ ok: true, slug, name: name.trim(), base_url: base_url?.trim() || null });
  });

  r.delete('/:slug', (req, res) => {
    const info = db.prepare('DELETE FROM sites WHERE slug = ?').run(req.params.slug);
    if (!info.changes) return res.status(404).json({ error: 'Site not found.' });
    res.json({ ok: true });
  });

  return r;
}
