#!/usr/bin/env node
// Bruncsoft Connect CLI:  init | start | key:rotate
//
//   bruncsoft-connect init                 # mint the API key (printed once)
//   bruncsoft-connect start --port 8787     # run the hub
//   bruncsoft-connect key:rotate            # issue a new key, retire the old one

import { resolve } from 'path';
import { openDb, getConfig, setKey } from '../src/db.js';
import { generateKey, keyHash, keyPrefix } from '../src/key.js';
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

function printKey(key) {
  console.log('\n  Your API key (shown once — store it now, it is not recoverable):\n');
  console.log(`    ${key}\n`);
  console.log('  Use it as:  Authorization: Bearer <key>   or   x-api-key: <key>\n');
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
    console.log('Key rotated — the previous key no longer works.');
    printKey(key);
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
    console.log('Usage: bruncsoft-connect <init|start|key:rotate> [--port N] [--host H] [--data DIR] [--restrict-private]');
    process.exit(cmd ? 1 : 0);
}
