// Synthetic recording in the exact raw formats the real feeds use (NEX epoch/seq, mirrored price_change legs, Chainlink payloads).
// For testing the pipeline only. node arb/mkrec.js out.jsonl [windows]
import fs from 'node:fs';
import { twapProb } from './util.js';
const SIZES = [40, 80, 120, 160, 200];
export function* events({ windows = 12, seed = 7, gapAt = 4, epochAt = 7, lagMs = 1500 } = {}) {
  let s = seed >>> 0; const rn = () => (s = (s * 1664525 + 1013904223) >>> 0) / 4294967296, norm = () => Math.sqrt(-2 * Math.log(rn() || 1e-9)) * Math.cos(2 * Math.PI * rn());
  const T0 = Math.floor(1.8e12 / 300000) * 300000, dt = 100, spw = 3000, S = [87000], lag = lagMs / dt, tick = 0.01;
  let epoch = 'e1', seq = 0, g = 0, price = 87000;
  const r = x => +(Math.round(x / tick) * tick).toFixed(4), lv = (p0, d) => SIZES.map((z, i) => ({ p: +(p0 + d * i * tick).toFixed(4), s: z }));
  const books = m => ({ ub: lv(r(m - tick), -1), ua: lv(r(m + tick), 1) });
  const mkts = w => [0, 1].map(k => { const st = (T0 / 1000) + (w + k) * 300; return { slug: 'btc-updown-5m-' + st, h: 5, start: st, end: st + 300, ref: null, up: 'U' + st, dn: 'D' + st }; });
  const snap = (id, bids, asks, t) => JSON.stringify({ event_type: 'book', asset_id: id, bids: bids.map(x => ({ price: String(x.p), size: String(x.s) })), asks: asks.map(x => ({ price: String(x.p), size: String(x.s) })), epoch, seq, timestamp: t });
  for (let w = 0; w < windows; w++) {
    const st = T0 + w * 300000, K = S[g], ids = { u: 'U' + st / 1000, d: 'D' + st / 1000 }; let prev = null;
    yield { k: 'markets', t: st - 4000, d: mkts(w) };
    if (w === epochAt) { epoch = 'e2'; seq = 0; }
    for (let i = 0; i < spw; i++) {
      g++; S.push(S[g - 1] + 5 * Math.sqrt(dt / 1000) * norm()); const t = st + i * dt, tau = 300 - i * dt / 1000;
      if (i % 10 === 0) yield { k: 'cl', t, d: JSON.stringify({ topic: 'crypto_prices_chainlink', type: 'update', timestamp: t, payload: { symbol: 'btc/usd', timestamp: t, value: S[g] - 1.5 } }) };
      if (i % 50 === 0) yield { k: 'pm', t, d: 'PONG' };
      yield { k: 'bn', t, d: JSON.stringify({ stream: 'btcusdt@aggTrade', data: { e: 'aggTrade', p: String(S[g].toFixed(1)), T: t } }) };
      const gl = Math.max(0, g - lag), nPast = Math.round((60 - tau) / (dt / 1000)); let avg = 0;
      if (tau < 60) { let a = 0, n = 0; for (let k = Math.max(0, gl - nPast); k <= gl; k++) { a += S[k]; n++; } avg = a / n; }
      const m = Math.min(.97, Math.max(.03, twapProb(S[gl], avg, tau, K, 5))), b = books(m);
      if (i === 0 || (w === epochAt && i === 0)) { yield { k: 'pm', t, d: snap(ids.u, b.ub, b.ua, t) }; yield { k: 'pm', t, d: snap(ids.d, b.ua.map(x => ({ p: +(1 - x.p).toFixed(4), s: x.s })), b.ub.map(x => ({ p: +(1 - x.p).toFixed(4), s: x.s })), t) }; prev = b; continue; }
      const ch = [], add = (side, p, z, mirror) => { seq++; ch.push({ asset_id: ids.u, price: String(p), size: String(z), side, epoch, seq }); ch.push({ asset_id: ids.d, price: String(+(1 - p).toFixed(4)), size: String(z), side: side === 'BUY' ? 'SELL' : 'BUY', epoch, seq }); };
      if (w === gapAt && i === 1500) seq += 3;   // simulated lost messages
      for (const [side, cur, old] of [['BUY', b.ub, prev.ub], ['SELL', b.ua, prev.ua]]) {
        const om = new Map(old.map(x => [x.p, x.s])), cm = new Map(cur.map(x => [x.p, x.s]));
        for (const [p, z] of cm) if (om.get(p) !== z) add(side, p, z);
        for (const [p] of om) if (!cm.has(p)) add(side, p, 0);
      }
      if (ch.length) {
        const sq = ch.map(x => x.seq); const msg = JSON.stringify({ event_type: 'price_change', market: 'm' + w, price_changes: ch, timestamp: t }); yield { k: 'pm', t, d: msg };
      }
      if (w === gapAt && i === 1520) { yield { k: 'pm', t, d: snap(ids.u, b.ub, b.ua, t) }; yield { k: 'pm', t, d: snap(ids.d, b.ua.map(x => ({ p: +(1 - x.p).toFixed(4), s: x.s })), b.ub.map(x => ({ p: +(1 - x.p).toFixed(4), s: x.s })), t) }; }   // resubscribe snapshot
      prev = b;
    }
  }
  yield { k: 'markets', t: T0 + windows * 300000 + 1000, d: [] };
}
if (process.argv[1].endsWith('mkrec.js')) {
  const out = fs.createWriteStream(process.argv[2] || 'synthetic.jsonl'); for (const e of events({ windows: +process.argv[3] || 12 })) out.write(JSON.stringify(e) + '\n'); out.end();
}
