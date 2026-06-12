// Modest in-memory rate limiter (resets on restart). Single-tenant self-host, so
// this is a guard rail against runaway loops, not a multi-user quota.

const buckets = new Map();

export function rateLimited(key, { max, windowMs }) {
  const now = Date.now();
  let b = buckets.get(key);
  if (!b || now > b.reset) {
    b = { count: 0, reset: now + windowMs };
    buckets.set(key, b);
  }
  if (buckets.size > 10_000) {
    for (const [k, v] of buckets) if (now > v.reset) buckets.delete(k);
  }
  b.count++;
  return b.count > max;
}

// Express middleware: limit requests per client IP.
export function rateLimit({ max = 240, windowMs = 60_000 } = {}) {
  return (req, res, next) => {
    if (rateLimited(`ip:${req.ip}`, { max, windowMs }))
      return res.status(429).json({ error: 'Too many requests — slow down.' });
    next();
  };
}
