#!/usr/bin/env node
// Bruncsoft Connect CLI:  init | start | key:rotate | sites | site:add | site:key
//
//   bruncsoft-connect init                          # mint the ADMIN key (printed once)
//   bruncsoft-connect start --port 8787              # run the hub
//   bruncsoft-connect key:rotate                     # new admin key, retire the old one
//   bruncsoft-connect sites                          # list sites and their key labels
//   bruncsoft-connect site:add --name "My Shop"      # register a site + issue ITS key
//   bruncsoft-connect site:key --site my-shop        # rotate one site's key
//
// The admin key runs the install. Every connected site gets its OWN key, issued here
// and verified here — nothing about any key leaves this machine.

import { resolve } from 'path';
import { openDb, getConfig, setKey, setSiteKey, activeSiteKey } from '../src/db.js';
import { generateKey, keyHash, keyPrefix } from '../src/key.js';
import { slugify, uniqueSlug } from '../src/util.js';
import { createApp } from '../src/app.js';

function parseArgs(argv) {
  const opts = {};
  let cmd = null;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      if (eq !== -1) { opts[a.slice(2, eq)] = a.slice(eq + 1); }
      else if (i + 1 < argv.length && !argv[i + 1].startsWith('--')) { opts[a.slice(2)] = argv[++i]; }
      else { opts[a.slice(2)] = true; }
    } else if (!cmd) {
      cmd = a;
    }
  }
  return { cmd, opts };
}

function printKey(key, what = 'Your admin API key') {
  console.log(`\n  ${what} (shown once — store it now, it is not recoverable):\n`);
  console.log(`    ${key}\n`);
  console.log('  Use it as:  Authorization: Bearer <key>   or   x-api-key: <key>\n');
}

// Issue (or re-issue) the key belonging to one site. Whatever that site held before
// stops working immediately — a site is never left holding two live keys.
function issueSiteKey(db, siteId) {
  const key = generateKey('site');
  setSiteKey(db, siteId, keyHash(key), keyPrefix(key));
  return key;
}

const { cmd, opts } = parseArgs(process.argv.slice(2));
const dataDir = resolve(opts.data || process.env.CONNECT_DATA || './data');
const port    = Number(opts.port || process.env.PORT || 8787);
const host    = opts.host || process.env.HOST || '127.0.0.1';
const restrictPrivate = opts['restrict-private'] === true || opts['restrict-private'] === 'true';

const db = openDb(dataDir);

switch (cmd) {
  case 'init': {
    if (getConfig(db)) {
      console.error('Already initialised. Use `key:rotate` to issue a new key.');
      process.exit(1);
    }
    const key = generateKey();
    setKey(db, keyHash(key), keyPrefix(key));
    console.log(`Initialised. Data dir: ${dataDir}`);
    printKey(key);
    break;
  }
  case 'key:rotate': {
    if (!getConfig(db)) { console.error('Not initialised. Run `init` first.'); process.exit(1); }
    const key = generateKey();
    setKey(db, keyHash(key), keyPrefix(key));
    console.log('Admin key rotated — the previous one no longer works. Site keys are untouched.');
    printKey(key);
    break;
  }
  case 'sites': {
    const rows = db.prepare('SELECT id, slug, name, base_url FROM sites ORDER BY id DESC').all();
    if (!rows.length) { console.log('No sites yet. Add one with `site:add --name "My Shop"`.'); break; }
    for (const s of rows) {
      const k = activeSiteKey(db, s.id);
      console.log(`  ${s.slug.padEnd(24)} ${s.name}`);
      console.log(`  ${''.padEnd(24)} key: ${k ? `${k.key_prefix}  issued ${k.created_at}  last used ${k.last_used_at || 'never'}` : 'none — rotate to issue one'}`);
    }
    break;
  }
  case 'site:add': {
    const name = typeof opts.name === 'string' ? opts.name.trim() : '';
    if (!name) { console.error('Usage: site:add --name "My Shop" [--url https://shop.example.com]'); process.exit(1); }
    const url = typeof opts.url === 'string' ? opts.url.trim() : null;
    if (url) {
      try { const u = new URL(url); if (!['http:', 'https:'].includes(u.protocol)) throw 0; }
      catch { console.error('--url must be an http(s) URL.'); process.exit(1); }
    }
    const slug = uniqueSlug(db, 'sites', slugify(name));
    const info = db.prepare('INSERT INTO sites (slug, name, base_url) VALUES (?, ?, ?)').run(slug, name, url);
    console.log(`Site registered: ${slug}`);
    printKey(issueSiteKey(db, info.lastInsertRowid), `API key for "${name}" — this site's alone`);
    break;
  }
  case 'site:key': {
    const slug = typeof opts.site === 'string' ? opts.site.trim() : '';
    const site = slug && db.prepare('SELECT id, name FROM sites WHERE slug = ?').get(slug);
    if (!site) { console.error('Usage: site:key --site <slug>   (see `sites`)'); process.exit(1); }
    console.log(`Rotated the key for ${slug} — its previous key no longer works.`);
    printKey(issueSiteKey(db, site.id), `New API key for "${site.name}"`);
    break;
  }
  case 'start': {
    if (!getConfig(db)) { console.error('Not initialised. Run `bruncsoft-connect init` first.'); process.exit(1); }
    const app = createApp(db, { restrictPrivate });
    app.listen(port, host, () => {
      console.log(`Bruncsoft Connect listening on http://${host}:${port}`);
      if (host !== '127.0.0.1' && host !== 'localhost')
        console.log('  ⚠  Bound to a non-loopback address — make sure it is behind HTTPS / a firewall.');
      if (restrictPrivate) console.log('  Private-address fetch guard: ON');
    });
    break;
  }
  default:
    console.log('Usage: bruncsoft-connect <init|start|key:rotate|sites|site:add|site:key>');
    console.log('       [--port N] [--host H] [--data DIR] [--restrict-private]');
    console.log('       site:add --name "My Shop" [--url https://shop.example.com]');
    console.log('       site:key --site <slug>');
    process.exit(cmd ? 1 : 0);
}
