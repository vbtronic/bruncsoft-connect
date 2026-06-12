// The step engine — a clean reimplementation of the workflow core.
// A connection is a list of steps run whenever data arrives. Steps share a context
// and pass their output forward via {{placeholders}}.

import { assertAllowedUrl } from './ssrf.js';

export const MAX_STEPS = 12;
const FETCH_TIMEOUT_MS = 10_000;
const FETCH_MAX_BYTES  = 512 * 1024;
const FETCH_METHODS    = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'];
const WHEN_OPS         = ['equals', 'not_equals', 'contains'];

// ── Template engine ───────────────────────────────────────────────────────────
// A string that is exactly one placeholder keeps the value's original type;
// mixed strings are interpolated as text.

const PLACEHOLDER        = /\{\{\s*([\w$-]+(?:\.[\w$-]+)*)\s*\}\}/g;
const SINGLE_PLACEHOLDER = /^\{\{\s*([\w$-]+(?:\.[\w$-]+)*)\s*\}\}$/;

function getPath(ctx, path) {
  return path.split('.').reduce((o, k) => (o == null ? undefined : o[k]), ctx);
}

export function render(node, ctx) {
  if (typeof node === 'string') {
    const single = node.match(SINGLE_PLACEHOLDER);
    if (single) {
      const v = getPath(ctx, single[1]);
      return v === undefined ? null : v;
    }
    return node.replace(PLACEHOLDER, (_, p) => {
      const v = getPath(ctx, p);
      if (v === undefined || v === null) return '';
      return typeof v === 'object' ? JSON.stringify(v) : String(v);
    });
  }
  if (Array.isArray(node)) return node.map(n => render(n, ctx));
  if (node && typeof node === 'object')
    return Object.fromEntries(Object.entries(node).map(([k, v]) => [k, render(v, ctx)]));
  return node;
}

// ── Validation ──────────────────────────────────────────────────────────────────

export function validateSteps(steps) {
  if (!Array.isArray(steps) || !steps.length) return 'steps must be a non-empty array.';
  if (steps.length > MAX_STEPS) return `Too many steps (max ${MAX_STEPS}).`;
  for (const [i, s] of steps.entries()) {
    if (!s || typeof s !== 'object') return `Step ${i + 1}: must be an object.`;
    if (s.type === 'transform') {
      if (s.output === undefined) return `Step ${i + 1} (transform): "output" template is required.`;
    } else if (s.type === 'fetch') {
      if (typeof s.url !== 'string' || !s.url.trim()) return `Step ${i + 1} (fetch): "url" is required.`;
      if (s.method && !FETCH_METHODS.includes(String(s.method).toUpperCase()))
        return `Step ${i + 1} (fetch): unsupported method "${s.method}".`;
      if (s.headers && (typeof s.headers !== 'object' || Array.isArray(s.headers)))
        return `Step ${i + 1} (fetch): "headers" must be an object.`;
    } else if (s.type === 'when') {
      if (s.left === undefined || s.right === undefined)
        return `Step ${i + 1} (when): "left" and "right" are required.`;
      if (s.op && !WHEN_OPS.includes(s.op))
        return `Step ${i + 1} (when): "op" must be one of ${WHEN_OPS.join(', ')}.`;
    } else {
      return `Step ${i + 1}: unknown type "${s.type}". Supported: transform, fetch, when.`;
    }
  }
  return null;
}

// ── Execution ─────────────────────────────────────────────────────────────────

// Returned by a `when` step whose condition is false — the run stops silently.
export const SKIP = Symbol('skip');

async function runFetchStep(step, ctx, opts) {
  const urlStr = render(step.url, ctx);
  const url = await assertAllowedUrl(typeof urlStr === 'string' ? urlStr : String(urlStr), opts);
  const method = (step.method || 'GET').toUpperCase();
  const headers = { 'User-Agent': 'Bruncsoft-Connect/0.1', ...render(step.headers || {}, ctx) };
  const init = { method, headers, signal: AbortSignal.timeout(FETCH_TIMEOUT_MS), redirect: 'error' };
  if (step.body !== undefined && method !== 'GET') {
    init.body = JSON.stringify(render(step.body, ctx));
    headers['Content-Type'] ||= 'application/json';
  }

  let res;
  try { res = await fetch(url, init); }
  catch (e) { throw new Error(`fetch step: request to ${url.hostname} failed (${e.cause?.code || e.name}).`); }

  if (Number(res.headers.get('content-length') || 0) > FETCH_MAX_BYTES)
    throw new Error('fetch step: response too large.');
  const text = await res.text();
  if (text.length > FETCH_MAX_BYTES) throw new Error('fetch step: response too large.');

  let body = text;
  if ((res.headers.get('content-type') || '').includes('json')) {
    try { body = JSON.parse(text); } catch { /* keep as text */ }
  }
  return { status: res.status, body };
}

async function runStep(step, ctx, opts) {
  switch (step.type) {
    case 'transform':
      return render(step.output, ctx);
    case 'fetch':
      return runFetchStep(step, ctx, opts);
    case 'when': {
      const norm = v => (v && typeof v === 'object') ? JSON.stringify(v) : String(v);
      const left  = norm(render(step.left, ctx));
      const right = norm(render(step.right, ctx));
      const op = step.op || 'not_equals';
      const pass = op === 'equals'   ? left === right
                 : op === 'contains' ? left.includes(right)
                 :                     left !== right;
      return pass ? ctx.prev : SKIP; // pass-through so the next {{prev}} is unchanged
    }
  }
}

// Run a connection's steps over `input`. Returns the final output, or SKIP if a
// `when` gate stopped the run. `state.last` is the previous successful result.
export async function runPipeline(steps, input, opts = {}) {
  const ctx = {
    input,
    prev: input,
    steps: [],
    state: { last: opts.lastResult ?? null },
    meta: { now: new Date().toISOString(), connection: opts.connection },
  };
  for (const step of steps) {
    const out = await runStep(step, ctx, opts);
    if (out === SKIP) return SKIP;
    ctx.steps.push(out);
    ctx.prev = out;
  }
  return ctx.prev;
}
