// Replay a recording (from record.js or paper.js with ARB_RECORD=1) through the same Trader used live.
// node arb/replay.js data/arb-record/2026-12-19.jsonl [--balance 1000] [--set arb.makerBid=0.44 --set dir.on=0]
import fs from 'node:fs';
import readline from 'node:readline';
import cfg from './config.js';
import { Trader } from './trader.js';
export async function replay(files, o = {}) {
  const tr = new Trader(cfg, { balance: o.balance ?? 1000, cfg: o.cfg });
  for (const f of files) for await (const line of readline.createInterface({ input: fs.createReadStream(f), crlfDelay: Infinity })) {
    if (!line) continue; let e; try { e = JSON.parse(line); } catch { continue; }
    if (['markets', 'pm', 'cl', 'bn', 'cb'].includes(e.k)) tr.ingest(e.k, e.d, e.t);
  }
  return tr;
}
if (process.argv[1].endsWith('replay.js')) {
  const a = process.argv.slice(2), files = a.filter((x, i) => !x.startsWith('--') && !a[i - 1]?.startsWith('--'));
  const bi = a.indexOf('--balance'), o = { balance: bi < 0 ? 1000 : +a[bi + 1], cfg: {} };
  a.forEach((x, i) => { if (x === '--set') { const [k, v] = a[i + 1].split('='), [g, n] = k.split('.'); (o.cfg[g] ||= {})[n] = v === '0' ? false : v === '1' ? true : +v; } });
  if (!files.length) { console.error('usage: node arb/replay.js <recording.jsonl> [--balance 1000] [--set group.key=value]'); process.exit(1); }
  console.log((await replay(files, o)).text());
}
