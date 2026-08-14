// The hub server. Everything except the health root requires the API key.

import express from 'express';
import helmet from 'helmet';
import { getConfig } from './db.js';
import { requireKey, requireAdmin } from './auth.js';
import { rateLimit } from './ratelimit.js';
import { sitesRouter } from './routes/sites.js';
import { connectionsRouter, runRouter } from './routes/connections.js';

export function createApp(db, opts = {}) {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', opts.trustProxy ?? true); // intended to run behind a reverse proxy
  app.use(helmet());
  app.use(express.json({ limit: '256kb' }));

  // Public, unauthenticated health check. Deliberately leaks nothing but whether
  // the install has been initialised.
  app.get('/', (_req, res) => {
    res.json({ service: 'Bruncsoft Connect', version: '0.2.0', initialised: !!getConfig(db) });
  });

  // Everything below is gated by a key and rate-limited. Defining sites, connections
  // and keys is the admin key's job; a site key gets no further than /c, where it can
  // push into a connection and read the latest result.
  app.use(rateLimit(opts.rateLimit));
  app.use(requireKey(db));
  app.use('/sites', requireAdmin, sitesRouter(db));
  app.use('/connections', requireAdmin, connectionsRouter(db));
  app.use('/c', runRouter(db, opts));

  // JSON 404 + error handler (never leak stack traces).
  app.use((_req, res) => res.status(404).json({ error: 'Not found.' }));
  app.use((err, _req, res, _next) => {
    if (err?.type === 'entity.too.large') return res.status(413).json({ error: 'Request body too large.' });
    res.status(500).json({ error: 'Internal error.' });
  });

  return app;
}
