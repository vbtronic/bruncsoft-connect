// Connections — the workflows. Define one with a list of steps; then push data
// into /c/:slug/in to run it, and read the latest output from /c/:slug/out.

import { Router } from 'express';
import { slugify, uniqueSlug } from '../util.js';
import { requireAdmin } from '../auth.js';
import { validateSteps, runPipeline, SKIP } from '../engine.js';

const RUNS_KEPT = 50;

// ── Management: define / inspect / delete connections ─────────────────────────
export function connectionsRouter(db) {
  const r = Router();

  r.get('/', (_req, res) => {
    res.json(db.prepare('SELECT slug, name, created_at FROM connections ORDER BY id DESC').all());
  });

  r.post('/', (req, res) => {
    const { name, steps } = req.body ?? {};
    if (typeof name !== 'string' || !name.trim()) return res.status(400).json({ error: 'name is required.' });
    if (name.trim().length > 80) return res.status(400).json({ error: 'Name too long (max 80 chars).' });
    const stepError = validateSteps(steps);
    if (stepError) return res.status(400).json({ error: stepError });

    const slug = uniqueSlug(db, 'connections', slugify(name));
    db.prepare('INSERT INTO connections (slug, name, steps) VALUES (?, ?, ?)')
      .run(slug, name.trim(), JSON.stringify(steps));
    res.status(201).json({
      ok: true, slug, name: name.trim(),
      endpoints: { in: `/c/${slug}/in`, out: `/c/${slug}/out`, runs: `/c/${slug}/runs` },
    });
  });

  r.get('/:slug', (req, res) => {
    const c = db.prepare('SELECT slug, name, steps, created_at FROM connections WHERE slug = ?').get(req.params.slug);
    if (!c) return res.status(404).json({ error: 'Connection not found.' });
    res.json({ ...c, steps: JSON.parse(c.steps) });
  });

  r.delete('/:slug', (req, res) => {
    const info = db.prepare('DELETE FROM connections WHERE slug = ?').run(req.params.slug);
    if (!info.changes) return res.status(404).json({ error: 'Connection not found.' });
    res.json({ ok: true });
  });

  return r;
}

// ── Run: push data in, read result out ────────────────────────────────────────
export function runRouter(db, opts = {}) {
  const r = Router();

  const getConn = slug => db.prepare('SELECT * FROM connections WHERE slug = ?').get(slug);

  r.post('/:slug/in', async (req, res, next) => {
    try {
      const c = getConn(req.params.slug);
      if (!c) return res.status(404).json({ error: 'Connection not found.' });

      const lastOk = db.prepare(
        "SELECT result FROM runs WHERE connection_id = ? AND status = 'ok' ORDER BY id DESC LIMIT 1"
      ).get(c.id);

      const started = Date.now();
      let result, error = null;
      try {
        result = await runPipeline(JSON.parse(c.steps), req.body ?? {}, {
          ...opts,
          connection: c.slug,
          lastResult: lastOk ? JSON.parse(lastOk.result) : null,
        });
      } catch (e) {
        error = e.message;
      }
      const duration = Date.now() - started;

      // A skipped run (false `when`) is not stored — state.last keeps the last real result.
      if (!error && result === SKIP)
        return res.json({ ok: true, skipped: true, reason: 'when condition not met', duration_ms: duration });

      // Attribute the run to the site whose key pushed it (null when the admin key did),
      // so the history says which site sent what.
      const siteId = req.actor?.type === 'site' ? req.actor.siteId : null;
      db.prepare('INSERT INTO runs (connection_id, site_id, status, input, result, error, duration_ms) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(c.id, siteId, error ? 'error' : 'ok', JSON.stringify(req.body ?? {}),
             error ? null : JSON.stringify(result ?? null), error, duration);
      db.prepare(
        'DELETE FROM runs WHERE connection_id = ? AND id NOT IN (SELECT id FROM runs WHERE connection_id = ? ORDER BY id DESC LIMIT ?)'
      ).run(c.id, c.id, RUNS_KEPT);

      if (error) return res.status(422).json({ ok: false, error, duration_ms: duration });
      res.json({ ok: true, result: result ?? null, duration_ms: duration });
    } catch (e) { next(e); }
  });

  r.get('/:slug/out', (req, res) => {
    const c = getConn(req.params.slug);
    if (!c) return res.status(404).json({ error: 'Connection not found.' });
    const run = db.prepare(
      "SELECT result, created_at, duration_ms FROM runs WHERE connection_id = ? AND status = 'ok' ORDER BY id DESC LIMIT 1"
    ).get(c.id);
    if (!run) return res.status(404).json({ error: 'No result yet — push some input first.' });
    res.json({ connection: c.slug, result: JSON.parse(run.result), produced_at: run.created_at, duration_ms: run.duration_ms });
  });

  // History is admin-only: it holds what every site pushed, and one site has no
  // business reading another's input just because they share a connection.
  r.get('/:slug/runs', requireAdmin, (req, res) => {
    const c = getConn(req.params.slug);
    if (!c) return res.status(404).json({ error: 'Connection not found.' });
    const runs = db.prepare(
      `SELECT r.id, r.status, r.input, r.result, r.error, r.duration_ms, r.created_at, s.slug AS pushed_by
       FROM runs r LEFT JOIN sites s ON s.id = r.site_id
       WHERE r.connection_id = ? ORDER BY r.id DESC LIMIT 20`
    ).all(c.id);
    res.json(runs.map(r => ({ ...r, input: JSON.parse(r.input), result: r.result ? JSON.parse(r.result) : null })));
  });

  return r;
}
