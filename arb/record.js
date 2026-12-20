// Raw feed recorder (no trading). Run: BASE=https://<railway-domain> node arb/record.js   (Node 22+)
import fs from 'node:fs';
import path from 'node:path';
import { connectFeeds } from './feeds.js';
const BASE = process.env.BASE || `http://localhost:${process.env.PORT || 3000}`;
const dir = path.join(process.env.DATA_DIR || './data', 'arb-record'); fs.mkdirSync(dir, { recursive: true });
let out, day = '', ids = [];
const rec = (k, d, t = Date.now()) => { const s = new Date(t).toISOString().slice(0, 10); if (s !== day) { out?.end(); out = fs.createWriteStream(path.join(dir, s + '.jsonl'), { flags: 'a' }); day = s; } out.write(JSON.stringify({ t, k, d }) + '\n'); };
const feeds = connectFeeds(rec, () => ids);
async function poll() { try { const j = await (await fetch(BASE + '/api/terminal/markets')).json(); rec('markets', j.markets);
  const n = j.markets.flatMap(m => [m.up, m.dn]).filter(Boolean).sort(); if (n.join() !== ids.join()) { ids = n; feeds.reopen('pm'); } } catch {} }
await poll(); setInterval(poll, 5000); console.log('recording to', dir);
