import cfg from './config.js';
import { SimEx } from './simex.js';
import { Risk } from './risk.js';
import { Executor } from './executor.js';
import { Arb, Hedge, Dir } from './engines.js';
import { twapProb } from './util.js';

const rng = s => { s >>>= 0; const n = () => (s = (s * 1664525 + 1013904223) >>> 0) / 4294967296; return { next: n, norm: () => Math.sqrt(-2 * Math.log(n() || 1e-9)) * Math.cos(2 * Math.PI * n()) }; };
const SIZES = [40, 80, 120, 160, 200];
function mkBooks(m, c, dis) {
  const t = c.tick, r = x => +(Math.round(x / t) * t).toFixed(4), lv = (p0, dir) => SIZES.map((s, i) => ({ p: +(p0 + dir * i * t).toFixed(4), s }));
  const uA = r(m + t) - dis, dA = r(1 - m + t) - dis;     // mirrored book: ask(UP)+ask(DN) = 1 + 2 ticks, unless makers dislocate
  return { up: { bids: lv(r(m - t), -1), asks: lv(uA, 1) }, dn: { bids: lv(r(1 - m - t), -1), asks: lv(dA, 1) } };
}
const pct = (a, q) => a.length ? [...a].sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor(q * a.length))] : 0;

export function run(over = {}) {
  const c = structuredClone(cfg);
  for (const k of Object.keys(over)) c[k] && typeof c[k] === 'object' ? Object.assign(c[k], over[k]) : (c[k] = over[k]);
  const R = rng(c.sim.seed), dt = c.stepMs / 1000, spw = Math.round(c.window / dt), sg = c.sim.sigma;
  const lag = Math.round(c.sim.bookLagMs / c.stepMs), obsN = Math.max(1, Math.round(c.obsLagMs / c.stepMs)), W60 = Math.round(60 / dt);
  const S = [87000], P = [0, 87000], avg = (a, b) => (P[b + 1] - P[a]) / (b - a + 1);
  const risk = new Risk(c), engines = [Arb(c), Hedge(c), Dir(c)];
  const rep = { pnl: {}, fills: {}, lone: 0, lat: [], windows: c.sim.windows, ns: 0, ticks: 0, opps: 0, stale: 0 };
  let disUntil = -1, gapUntil = -1, g = 0;
  for (let w = 0; w < c.sim.windows; w++) {
    const ex = new SimEx(c), ex2 = new Executor(ex, risk), K = S[g], buf = []; engines.forEach(e => e.reset());
    if (w % 288 === 0) risk.pnlDay = 0;
    for (let i = 0; i < spw; i++) {
      g++; S.push(S[g - 1] + sg * Math.sqrt(dt) * R.norm()); P.push(P[g] + S[g]);
      const now = i * c.stepMs, tau = c.window - now / 1000;
      if (c.sim.dislocation && R.next() < c.sim.dislocationRate * dt) disUntil = g + Math.round(1 / dt);
      if (c.sim.gapRate && R.next() < c.sim.gapRate * dt) gapUntil = g + Math.round(2 / dt);
      const gl = Math.max(0, g - lag), nPast = Math.round((60 - tau) / dt);
      const avgL = tau < 60 ? avg(Math.max(0, gl - nPast), gl) : 0, avgF = tau < 60 ? avg(Math.max(0, g - nPast), g) : 0;
      const m = Math.min(0.97, Math.max(0.03, twapProb(S[gl], avgL, tau, K, sg)));
      const books = mkBooks(m, c, g < disUntil ? c.sim.dislocation : 0);
      buf.push(books); const obs = buf.length > obsN ? buf.shift() : buf[0];
      for (const e of ex.step(now, books)) { if (e.type === 'MATCHED') { rep.fills[e.engine] = (rep.fills[e.engine] || 0) + 1; if (e.kind === 'taker') rep.lat.push(e.latency); } }
      let sig = sg; if (g > 1300) { let a = 0; for (let k = 0; k < 60; k++) { const d = S[g - 20 * k] - S[g - 20 * k - 20]; a += d * d; } sig = Math.sqrt(a / 60); }
      const x = { now, t: now / 1000, tau, books: obs, bookAgeMs: c.obsLagMs, bookStale: g < gapUntil, fast: S[g], open: K, sigma: sig, avgPast: avgF,
        invOf: o => ex.inv(o), windowSpent: ex.bought + ex.reserved(), exposure: ex.lotsCost() + ex.reserved() };
      if (x.bookStale) rep.stale++;
      const t0 = process.hrtime.bigint(), out = []; for (const e of engines) out.push(...e.onTick(x));
      rep.ns += Number(process.hrtime.bigint() - t0); rep.ticks++;
      if (out.length) ex2.submit(out, x, now);
    }
    const ai = ex.inv(['arb', 'hedge']); if (Math.abs(ai.UP.q - ai.DN.q) > 1e-9) rep.lone++;
    ex.settle(avg(g - W60 + 1, g) >= K);
    for (const [k, v] of Object.entries(ex.pnl)) rep.pnl[k] = (rep.pnl[k] || 0) + v;
    rep.fees = (rep.fees || 0) + ex.fees; risk.pnlDay += ex.cash;
  }
  rep.opps = engines[0].stats().opportunities; rep.rej = risk.rej; rep.sent = ex2sent(engines, null);
  return rep;
}
const ex2sent = () => undefined;
export function print(r, title) {
  const f = x => (x >= 0 ? '+' : '') + x.toFixed(2), tot = Object.values(r.pnl).reduce((a, b) => a + b, 0);
  console.log(`\n== ${title} (${r.windows} windows) ==`);
  for (const e of ['arb', 'hedge', 'dir']) console.log(`  ${e.padEnd(6)} pnl ${f(r.pnl[e] || 0).padStart(8)}   fills ${r.fills[e] || 0}`);
  console.log(`  total ${f(tot)}  fees paid ${r.fees.toFixed(2)}  taker pairs found ${r.opps}  windows ending with a lone leg ${r.lone}`);
  console.log(`  taker fill latency ms p50 ${pct(r.lat, .5)} p95 ${pct(r.lat, .95)} p99 ${pct(r.lat, .99)}   engine cost ${(r.ns / r.ticks / 1000).toFixed(1)} us/tick   risk rejects ${JSON.stringify(r.rej)}`);
}
if (process.argv[1].endsWith('sim.js')) {
  const a = process.argv.slice(2), g = k => { const i = a.indexOf('--' + k); return i < 0 ? undefined : +a[i + 1]; };
  const over = { sim: {} }; if (g('windows')) over.sim.windows = g('windows'); if (g('lag') != null) over.sim.bookLagMs = g('lag');
  if (g('dis')) over.sim.dislocation = g('dis'); if (g('gap')) over.sim.gapRate = g('gap'); if (g('delay')) over.takerDelayMs = g('delay');
  print(run(over), 'custom run');
}
