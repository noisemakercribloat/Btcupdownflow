// Live paper trading on real feeds with a persistent virtual balance. Start with ARB_PAPER=1 (server.js does the rest).
// Env: ARB_BALANCE (1000), ARB_RECORD=1 to also save raw feeds for replay, ARB_KEEP_DAYS (2), DATA_DIR.
import fs from 'node:fs';
import path from 'node:path';
import cfg from './config.js';
import { Trader, freshState } from './trader.js';
import { connectFeeds } from './feeds.js';

export async function start(o = {}) {
  if (typeof WebSocket === 'undefined') { console.error('[arb] needs Node 22+ (global WebSocket). Paper trader not started.'); return null; }
  const base = o.base || 'http://127.0.0.1:' + (process.env.PORT || 3000), bal = +process.env.ARB_BALANCE || 1000;
  const dir = path.join(process.env.DATA_DIR || './data', 'arb-paper'); fs.mkdirSync(path.join(dir, 'raw'), { recursive: true });
  const sf = path.join(dir, 'state.json'), lf = fs.createWriteStream(path.join(dir, 'ledger.jsonl'), { flags: 'a' });
  let state; try { state = JSON.parse(fs.readFileSync(sf, 'utf8')); console.log('[arb] resumed paper account, balance', state.balance); } catch { state = freshState(bal); }
  let ids = [], feeds, raw = null, rawDay = '';
  const tr = new Trader(cfg, { state, onLedger: row => { if (row.type !== 'fill' || row.status === 'MATCHED') lf.write(JSON.stringify(row) + '\n'); if (row.type === 'window') { save(); official(row); } }, onResync: () => feeds?.reopen('pm'), clOff: () => !!feeds?.off.cl });
  const save = () => { try { tr.a.kill = tr.c.risk.kill; fs.writeFileSync(sf + '.tmp', JSON.stringify(tr.a)); fs.renameSync(sf + '.tmp', sf); } catch (e) { console.error('[arb] save failed', e.message); } };
  const keep = (+process.env.ARB_KEEP_DAYS || 2) * 864e5;
  const rec = (k, d, t) => { if (process.env.ARB_RECORD !== '1') return; const day = new Date(t).toISOString().slice(0, 10);
    if (day !== rawDay) { raw?.end(); rawDay = day; raw = fs.createWriteStream(path.join(dir, 'raw', day + '.jsonl'), { flags: 'a' });
      for (const f of fs.readdirSync(path.join(dir, 'raw'))) { const p = path.join(dir, 'raw', f); if (Date.now() - fs.statSync(p).mtimeMs > keep) fs.unlinkSync(p); } }
    raw.write(JSON.stringify({ t, k, d }) + '\n'); };
  async function official(row) {   // cross-check our TWAP settlement against Polymarket's own outcome a couple of minutes later
    setTimeout(async () => { try { const j = await (await fetch('https://gamma-api.polymarket.com/markets?slug=' + row.slug)).json(), m = j[0];
      const p = JSON.parse(m.outcomePrices), oc = JSON.parse(m.outcomes); const i = oc.findIndex(x => /up/i.test(x)); if (m.closed && i >= 0 && (+p[0] === 1 || +p[1] === 1)) tr.official(row.slug, +p[i] === 1); } catch {} }, 150000);
  }
  feeds = connectFeeds((k, d, t) => { tr.ingest(k, d, t); rec(k, d, t); }, () => ids);
  const poll = async () => { try { const j = await (await fetch(base + '/api/terminal/markets')).json(); const t = Date.now(); tr.ingest('markets', j.markets, t); rec('markets', j.markets, t);
    const n = j.markets.flatMap(m => [m.up, m.dn]).filter(Boolean).sort(); if (n.join() !== ids.join()) { ids = n; feeds.reopen('pm'); } } catch {} };
  setInterval(() => tr.advance(Date.now()), 100); setInterval(poll, 5000); setInterval(save, 20000); poll();
  console.log('[arb] paper trader running, balance', state.balance);
  return {
    status: () => ({ ...tr.report(), feeds: feeds.st, feedOff: feeds.off, diag: feeds.diag, mode: 'paper' }),
    ledger: n => tr.ledger.slice(-n).reverse(),
    control: a => { if (a === 'kill') tr.c.risk.kill = true; else if (a === 'resume') tr.c.risk.kill = false;
      else if (a === 'reset') { tr.a = freshState(bal); tr.c.risk.kill = false; tr.risk.pnlDay = 0; tr.win = null; } else return { error: 'unknown action' }; save(); return { ok: true, kill: tr.c.risk.kill }; },
  };
}
