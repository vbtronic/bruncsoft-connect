import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { generateKey, keyHash, keyPrefix, looksValid, verifyKey, keyKind } from '../src/key.js';
import { openDb, setKey, getConfig } from '../src/db.js';
import { createApp } from '../src/app.js';

// ── Key unit tests (no server) ────────────────────────────────────────────────

test('key: generated keys are structurally valid and verify against their hash', () => {
  const key = generateKey();
  assert.ok(key.startsWith('bsc_'));
  assert.ok(looksValid(key));
  assert.ok(verifyKey(key, keyHash(key)));
  assert.ok(keyPrefix(key).startsWith('bsc_'));
});

test('key: garbage, typos and wrong keys are rejected', () => {
  const key = generateKey();
  assert.equal(looksValid('nope'), false);
  assert.equal(looksValid('bsc_short'), false);
  // flip one character → checksum fails offline
  const tampered = key.slice(0, -1) + (key.endsWith('A') ? 'B' : 'A');
  assert.equal(looksValid(tampered), false);
  // a different valid key must not verify against this hash
  assert.equal(verifyKey(generateKey(), keyHash(key)), false);
  assert.equal(verifyKey(null, keyHash(key)), false);
});

test('key: two generated keys never collide', () => {
  const seen = new Set();
  for (let i = 0; i < 1000; i++) seen.add(generateKey());
  assert.equal(seen.size, 1000);
});

test('key: admin and site keys are distinguishable and not interchangeable', () => {
  const admin = generateKey('admin');
  const site  = generateKey('site');
  assert.equal(keyKind(admin), 'admin');
  assert.equal(keyKind(site), 'site');
  // 'bscs_' must not read as the 'bsc_' prefix, or a site key would pass as admin.
  assert.ok(site.startsWith('bscs_'));
  assert.equal(admin.startsWith('bscs_'), false);
  // Asking for one kind rejects the other, even though both are structurally sound.
  assert.equal(looksValid(site, 'admin'), false);
  assert.equal(looksValid(admin, 'site'), false);
  assert.equal(verifyKey(site, keyHash(site), 'admin'), false);
  assert.ok(verifyKey(site, keyHash(site), 'site'));
});

// ── API integration tests ─────────────────────────────────────────────────────

let dir, db, server, base, KEY;

before(async () => {
  dir = mkdtempSync(join(tmpdir(), 'connect-test-'));
  db = openDb(dir);
  KEY = generateKey();
  setKey(db, keyHash(KEY), keyPrefix(KEY));
  const app = createApp(db, { trustProxy: false });
  server = app.listen(0);
  await new Promise(r => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(() => {
  server?.close();
  db?.close();
  rmSync(dir, { recursive: true, force: true });
});

function hdrs() { return { 'Content-Type': 'application/json', Authorization: `Bearer ${KEY}` }; }
const post = (p, body, h) => fetch(base + p, { method: 'POST', headers: h ?? hdrs(), body: JSON.stringify(body) });
const get  = (p, h) => fetch(base + p, { headers: h ?? hdrs() });
const del  = (p) => fetch(base + p, { method: 'DELETE', headers: hdrs() });

test('health root is public and reports initialised', async () => {
  const r = await fetch(base + '/');
  assert.equal(r.status, 200);
  const j = await r.json();
  assert.equal(j.initialised, true);
  assert.equal(j.service, 'Bruncsoft Connect');
});

test('auth: missing/invalid key → 401, valid key → 200', async () => {
  assert.equal((await fetch(base + '/sites')).status, 401);
  assert.equal((await get('/sites', { Authorization: 'Bearer nope' })).status, 401);
  assert.equal((await get('/sites')).status, 200);
});

test('sites: create, list, delete', async () => {
  let r = await post('/sites', { name: 'My Shop', base_url: 'https://shop.example.com' });
  assert.equal(r.status, 201);
  const site = await r.json();
  assert.ok(site.slug);

  r = await post('/sites', { name: 'Bad', base_url: 'ftp://nope' });
  assert.equal(r.status, 400);

  const list = await (await get('/sites')).json();
  assert.ok(list.some(s => s.slug === site.slug));

  assert.equal((await del(`/sites/${site.slug}`)).status, 200);
  assert.equal((await del(`/sites/${site.slug}`)).status, 404);
});

test('sites: registering a site issues that site its own key', async () => {
  const a = await (await post('/sites', { name: 'Site A' })).json();
  const b = await (await post('/sites', { name: 'Site B' })).json();
  assert.ok(a.key.startsWith('bscs_'));
  assert.ok(b.key.startsWith('bscs_'));
  assert.notEqual(a.key, b.key); // the whole point: every site holds a different secret

  // Listing shows a label and never the key itself.
  const list = await (await get('/sites')).json();
  const row = list.find(s => s.slug === a.slug);
  assert.ok(row.key.prefix.startsWith('bscs_'));
  assert.equal(JSON.stringify(list).includes(a.key), false);
});

test('site key: may run a connection, may not manage anything', async () => {
  const site = await (await post('/sites', { name: 'Pusher' })).json();
  const siteHdrs = { 'Content-Type': 'application/json', Authorization: `Bearer ${site.key}` };
  const conn = await (await post('/connections', {
    name: 'echo for site key',
    steps: [{ type: 'transform', output: { got: '{{input.value}}' } }],
  })).json();

  // Allowed: push in, read the latest result out.
  const ran = await (await post(`/c/${conn.slug}/in`, { value: 'from-site' }, siteHdrs)).json();
  assert.equal(ran.result.got, 'from-site');
  assert.equal((await (await get(`/c/${conn.slug}/out`, siteHdrs)).json()).result.got, 'from-site');

  // Refused: managing sites, connections or keys, and reading other sites' history.
  assert.equal((await get('/sites', siteHdrs)).status, 403);
  assert.equal((await post('/sites', { name: 'Sneaky' }, siteHdrs)).status, 403);
  assert.equal((await post(`/sites/${site.slug}/key`, {}, siteHdrs)).status, 403);
  assert.equal((await get('/connections', siteHdrs)).status, 403);
  assert.equal((await get(`/c/${conn.slug}/runs`, siteHdrs)).status, 403);

  // The admin key sees who pushed it.
  const runs = await (await get(`/c/${conn.slug}/runs`)).json();
  assert.equal(runs[0].pushed_by, site.slug);
});

test('site key: rotation and revocation cut the old key off', async () => {
  const site = await (await post('/sites', { name: 'Rotator' })).json();
  const conn = await (await post('/connections', {
    name: 'echo for rotation',
    steps: [{ type: 'transform', output: { got: '{{input.value}}' } }],
  })).json();
  const withKey = k => ({ 'Content-Type': 'application/json', Authorization: `Bearer ${k}` });
  const push = k => post(`/c/${conn.slug}/in`, { value: 'x' }, withKey(k));

  assert.equal((await push(site.key)).status, 200);

  const rotated = await (await post(`/sites/${site.slug}/key`, {})).json();
  assert.notEqual(rotated.key, site.key);
  assert.equal((await push(site.key)).status, 401);  // old key is dead the moment it is replaced
  assert.equal((await push(rotated.key)).status, 200);

  assert.equal((await del(`/sites/${site.slug}/key`)).status, 200);
  assert.equal((await push(rotated.key)).status, 401);
  assert.equal((await del(`/sites/${site.slug}/key`)).status, 404); // nothing left to revoke
});

test('site key: one site\'s key is not another site\'s key', async () => {
  const one = await (await post('/sites', { name: 'Tenant one' })).json();
  const two = await (await post('/sites', { name: 'Tenant two' })).json();
  const conn = await (await post('/connections', {
    name: 'echo for tenants',
    steps: [{ type: 'transform', output: { got: '{{input.value}}' } }],
  })).json();
  const hdr = k => ({ 'Content-Type': 'application/json', Authorization: `Bearer ${k}` });

  await post(`/c/${conn.slug}/in`, { value: 'one' }, hdr(one.key));
  await post(`/c/${conn.slug}/in`, { value: 'two' }, hdr(two.key));
  const runs = await (await get(`/c/${conn.slug}/runs`)).json();
  assert.deepEqual(runs.map(r => r.pushed_by), [two.slug, one.slug]);

  // Deleting a site takes its key with it (FK cascade).
  assert.equal((await del(`/sites/${one.slug}`)).status, 200);
  assert.equal((await post(`/c/${conn.slug}/in`, { value: 'one' }, hdr(one.key))).status, 401);
});

test('connections: validation rejects bad steps', async () => {
  let r = await post('/connections', { name: 'x', steps: [] });
  assert.equal(r.status, 400);
  r = await post('/connections', { name: 'x', steps: [{ type: 'mystery' }] });
  assert.equal(r.status, 400);
  assert.match((await r.json()).error, /unknown type/);
});

test('connections: when gate + transform — runs only on change', async () => {
  const r = await post('/connections', {
    name: 'change detector',
    steps: [
      { type: 'when', left: '{{input.value}}', op: 'not_equals', right: '{{state.last.value}}' },
      { type: 'transform', output: { value: '{{input.value}}', seen_at: '{{meta.now}}' } },
    ],
  });
  assert.equal(r.status, 201);
  const { slug } = await r.json();

  // first push: state.last is null → runs
  let out = await (await post(`/c/${slug}/in`, { value: 'a' })).json();
  assert.equal(out.result.value, 'a');

  // same value → skipped, nothing stored
  out = await (await post(`/c/${slug}/in`, { value: 'a' })).json();
  assert.equal(out.skipped, true);

  // new value → runs again
  out = await (await post(`/c/${slug}/in`, { value: 'b' })).json();
  assert.equal(out.result.value, 'b');

  // only two real runs; /out serves the latest
  const runs = await (await get(`/c/${slug}/runs`)).json();
  assert.equal(runs.length, 2);
  const latest = await (await get(`/c/${slug}/out`)).json();
  assert.equal(latest.result.value, 'b');
});



test('connections: pipeline error is recorded, not thrown', async () => {
  const r = await post('/connections', {
    name: 'broken fetch',
    steps: [{ type: 'fetch', url: 'http://this-host-does-not-exist.invalid/' }],
  });
  const { slug } = await r.json();
  const res = await post(`/c/${slug}/in`, {});
  assert.equal(res.status, 422);
  assert.equal((await res.json()).ok, false);
});
