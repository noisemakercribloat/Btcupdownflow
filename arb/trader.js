import defaults from './config.js';
import { Book } from './book.js';
import { SimEx } from './simex.js';
import { Risk } from './risk.js';
import { Executor } from './executor.js';
import { Arb, Hedge, Dir } from './engines.js';
import { diagnose } from './diagnose.js';

const ENG = ['arb', 'hedge', 'dir'];
const J = s => { if (typeof s !== 'string') return s; try { return JSON.parse(s); } catch { return null; } };
const pct = (a, q) => a.length ? [...a].sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor(q * a.length))] : 0;
export const freshState = balance => ({ start: balance, balance, since: Date.now(), seen: 0, kill: false, eq: [], windows: [], ups: {},
  tot: Object.fromEntries(ENG.map(e => [e, { pnl: 0, n: 0, s: 0, ss: 0, fills: 0, wins: 0 }])),
  cnt: { matchedTaker: 0, rejectedTaker: 0, makerPosted: 0, makerFilled: 0, lone: 0, gaps: 0, resyncs: 0, unresolved: 0, lowConf: 0, mismatch: 0, fees: 0, staleTicks: 0, opps: 0 }, lat: [] });

// One brain for live paper trading, replay and (later) live trading: feed it raw messages in time order, it trades a paper account.
export class Trader {
  constructor(c = defaults, o = {}) {
    this.c = structuredClone(c);
    for (const k of Object.keys(o.cfg || {})) typeof o.cfg[k] === 'object' ? Object.assign(this.c[k], o.cfg[k]) : (this.c[k] = o.cfg[k]);
    this.a = o.state || freshState(o.balance ?? 1000); this.c.risk.kill = this.c.risk.kill || this.a.kill;
    this.risk = new Risk(this.c); this.eng = [Arb(this.c), Hedge(this.c), Dir(this.c)];
    this.books = new Map(); this.cl = []; this.bn = null; this.basis = 0; this.s1 = []; this.s1t = 0; this.mk = []; this.win = null; this.nt = 0;
    this.cb = null; this.cbAt = 0; this.alive = 0; this.clAt = 0; this.bnAt = 0; this.day = ''; this.lastOpp = 0; this.lastResync = 0; this.ledger = [];
    this.clOff = o.clOff || (() => false); this.out = o.onLedger || (() => {}); this.resync = o.onResync || (() => {}); this.makeEx = o.makeEx || (cc => new SimEx(cc));
  }
  log(row) { this.ledger.push(row); if (this.ledger.length > 300) this.ledger.shift(); this.out(row); }
  book(id) { let b = this.books.get(id); if (!b) { b = new Book(); this.books.set(id, b); } return b; }
  view(id) { const b = this.books.get(id); if (!b || b.stale || (!b.bids.size && !b.asks.size)) return null; return { bids: b.levels('bids').slice(0, 10), asks: b.levels('asks').slice(0, 10) }; }
  src() { const t = this.nt; if (this.bn != null && t - this.bnAt < 5000) return this.bn; if (this.cb != null && t - this.cbAt < 5000) return this.cb; return null; }
  fast() { const s = this.src(); return s != null ? s + this.basis : (this.cl.length ? this.cl[this.cl.length - 1].p : null); }

  ingest(k, d, t) {
    this.advance(t);
    if (k === 'markets') { this.mk = (J(d) || []).filter(m => m.h === 5 && m.up && m.dn); return; }
    if (k === 'cl') { const m = J(d), p = m?.payload; if (!p) return;
      // PolyBolt: snapshot frames carry payload.data[] (last two minutes), live frames carry payload.value. Old RTDS frames also had payload.value.
      const pts = Array.isArray(p.data) ? p.data.map(q => ({ t: q.timestamp, p: +(q.full_accuracy_value ?? q.value) })) : p.value != null ? [{ t: p.timestamp || t, p: +(p.full_accuracy_value ?? p.value) }] : [];
      for (const x of pts) { if (!isFinite(x.p) || !x.t) continue; if (this.cl.length && x.t <= this.cl[this.cl.length - 1].t) continue; this.cl.push(x); this.clAt = t;
        const sp = this.src(); if (sp != null && !m.snapshot) this.basis = this.basis * 0.9 + (x.p - sp) * 0.1; }
      if (this.cl.length > 1200) this.cl.splice(0, 300); return; }
    if (k === 'bn') { const m = J(d), x = m?.data || m; if (x?.e !== 'aggTrade') return; this.bn = +x.p; this.bnAt = t;
      if (t - this.s1t >= 1000) { this.s1t = t; this.s1.push(this.fast()); if (this.s1.length > 130) this.s1.shift(); } return; }
    if (k === 'cb') { const m = J(d); if (m && (m.type === 'match' || m.type === 'last_match')) { this.cb = +m.price; this.cbAt = t;
      if (t - this.s1t >= 1000 && t - this.bnAt >= 5000) { this.s1t = t; this.s1.push(this.fast()); if (this.s1.length > 130) this.s1.shift(); } } return; }
    if (k === 'pm') {
      this.alive = t; const m = J(d); if (!m) return;
      for (const e of Array.isArray(m) ? m : [m]) {
        if (e.event_type === 'book') this.book(e.asset_id).snapshot({ epoch: e.epoch, seq: e.seq, bids: e.bids || [], asks: e.asks || [] });
        else if (e.event_type === 'price_change') for (const c of e.price_changes || []) {
          const bk = this.book(c.asset_id), was = bk.stale, r = bk.change({ epoch: c.epoch, seq: c.seq, side: c.side, price: c.price, size: c.size });
          if ((r === 'gap' || r === 'epoch-resync') && !was) { this.a.cnt.gaps++; if (t - this.lastResync > 3000) { this.lastResync = t; this.a.cnt.resyncs++; this.resync(); } }
        }
      }
    }
  }
  advance(t) { const dt = this.c.tradeStepMs || 100; if (!this.nt || t - this.nt > 600000) this.nt = t; while (this.nt <= t) { this.step(this.nt); this.nt += dt; } }
  twap(a, b) { let s = 0, n = 0; for (const x of this.cl) if (x.t >= a && x.t <= b) { s += x.p; n++; } return n ? { v: s / n, n } : null; }
  sigma() { const s = this.s1; if (s.length < 40) return this.c.sim.sigma; let a = 0, n = 0; for (let i = 1; i < s.length; i++) { const d = s[i] - s[i - 1]; a += d * d; n++; } return Math.sqrt(a / n) || this.c.sim.sigma; }

  step(t) {
    const day = new Date(t).toISOString().slice(0, 10); if (day !== this.day) { this.day = day; this.risk.pnlDay = 0; }
    const m = this.mk.find(x => t >= x.start * 1000 && t < x.end * 1000);
    if (this.win && (!m || m.slug !== this.win.m.slug)) this.close(t);
    if (!m) return;
    if (!this.win) { const ex = this.makeEx(this.c); this.win = { m, ex, xe: new Executor(ex, this.risk), open: null, lowConf: false, fills: {}, makerFilled: 0 }; this.eng.forEach(e => e.reset()); this.a.seen++; }
    const w = this.win, s = m.start * 1000;
    if (w.open == null) { const x = this.cl.find(y => y.t >= s - 1500 && y.t <= s + 4000); if (x) w.open = x.p; else if (t > s + 4000 && m.ref) { w.open = m.ref; w.lowConf = true; } }
    const bu = this.view(m.up), bd = this.view(m.dn), tau = m.end - t / 1000;
    if (!bu || !bd) { if (w.open != null) this.a.cnt.staleTicks++; return; }
    const books = { up: bu, dn: bd };
    for (const e of w.ex.step(t, books)) this.fill(e, t);
    if (w.open == null || tau < 1) return;
    const healthy = this.clOff() ? this.src() != null : t - this.clAt < 6000, age = t - this.alive;
    const stale = !healthy || age > this.c.risk.staleMs; if (stale) this.a.cnt.staleTicks++;
    const ap = tau < 60 ? this.twap(m.end * 1000 - 60000, t) : null, ex = w.ex;
    const x = { now: t, t: t / 1000 - m.start, tau, books, bookAgeMs: age, bookStale: stale, fast: this.fast(), open: w.open, sigma: this.sigma(), avgPast: ap ? ap.v : 0,
      invOf: o => ex.inv(o), windowSpent: ex.bought + ex.reserved(), exposure: ex.lotsCost() + ex.reserved(), balance: this.a.balance + ex.cash };
    const out = []; for (const e of this.eng) out.push(...e.onTick(x));
    const opp = this.eng[0].stats().opportunities; this.a.cnt.opps += opp - this.lastOpp; this.lastOpp = opp;
    if (out.length) for (const i of w.xe.submit(out, x, t)) if (i.kind === 'maker') this.a.cnt.makerPosted++;
  }
  fill(e, t) {
    const c = this.a.cnt, w = this.win;
    if (e.type === 'MATCHED') { w.fills[e.engine] = (w.fills[e.engine] || 0) + 1; this.a.tot[e.engine].fills++;
      if (e.kind === 'taker') { c.matchedTaker++; this.a.lat.push(e.latency); if (this.a.lat.length > 2000) this.a.lat.shift(); } else c.makerFilled++; }
    else if (e.kind === 'taker') c.rejectedTaker++;
    this.log({ type: 'fill', t, slug: w.m.slug, engine: e.engine, kind: e.kind, token: e.token, side: e.side, size: e.size, price: e.avg ?? e.price, fee: e.fee || 0, status: e.type });
  }
  close(t) {
    const w = this.win, m = w.m, a = this.a, ex = w.ex; this.win = null;
    if (w.open == null) return;
    const end = m.end * 1000, tw = this.twap(end - 60000, end); let up, conf = 'ok';
    if (tw && tw.n >= 20) up = tw.v >= w.open; else { conf = 'low'; up = (tw ? tw.v : (this.fast() ?? 0)) >= w.open; }
    if (conf === 'low' || w.lowConf) a.cnt.lowConf++;
    const ai = ex.inv(['arb', 'hedge']); if (Math.abs(ai.UP.q - ai.DN.q) > 1e-9) a.cnt.lone++;
    ex.settle(up); const pnl = {}; let any = false;
    for (const e of ENG) { const p = ex.pnl[e] || 0; pnl[e] = +p.toFixed(4); const tt = a.tot[e];
      if (w.fills[e] || p !== 0) { any = true; tt.n++; tt.s += p; tt.ss += p * p; tt.pnl += p; if (p > 0) tt.wins++; } }
    a.balance += ex.cash; a.cnt.fees += ex.fees; this.risk.pnlDay += ex.cash; a.ups[m.slug] = up;
    const keys = Object.keys(a.ups); if (keys.length > 60) delete a.ups[keys[0]];
    const row = { type: 'window', slug: m.slug, start: m.start, open: w.open, twap: tw ? +tw.v.toFixed(2) : null, up, conf, pnl, cash: +ex.cash.toFixed(4), bal: +a.balance.toFixed(2), fills: w.fills };
    if (any) { a.windows.push(row); if (a.windows.length > 200) a.windows.shift(); }
    a.eq.push([t, +a.balance.toFixed(2)]); if (a.eq.length > 3000) a.eq.splice(0, 500);
    this.log(row);
  }
  official(slug, up) { const mine = this.a.ups[slug]; if (mine == null) return; if (mine !== up) { this.a.cnt.mismatch++; this.log({ type: 'mismatch', slug, mine, official: up }); } }
  report() {
    const a = this.a, eng = {}; let tp = 0;
    for (const e of ENG) { const x = a.tot[e], mean = x.n ? x.s / x.n : 0, v = x.n > 1 ? Math.max(0, (x.ss - x.n * mean * mean) / (x.n - 1)) : 0; eng[e] = { ...x, mean, se: x.n > 1 ? Math.sqrt(v / x.n) : null }; tp += x.pnl; }
    const r = { account: { start: a.start, balance: +a.balance.toFixed(2), pnl: +(a.balance - a.start).toFixed(2), pct: +(100 * (a.balance - a.start) / a.start).toFixed(2), since: a.since, kill: this.c.risk.kill },
      eng, cnt: a.cnt, seen: a.seen, opps: a.cnt.opps, rej: this.risk.rej, lat: { p50: pct(a.lat, .5), p95: pct(a.lat, .95), p99: pct(a.lat, .99) },
      health: { cl: Date.now() - this.clAt, bn: Date.now() - this.bnAt, cb: Date.now() - this.cbAt, pm: Date.now() - this.alive, books: this.books.size }, recent: a.windows.slice(-20).reverse(), eq: a.eq.slice(-600), now: this.win ? { slug: this.win.m.slug, open: this.win.open } : null };
    r.advice = diagnose(r); return r;
  }
  text() {
    const r = this.report(), f = x => (x >= 0 ? '+' : '') + x.toFixed(2); const L = [];
    L.push(`Balance $${r.account.balance} (start $${r.account.start}, ${f(r.account.pnl)}, ${f(r.account.pct)}%) over ${r.seen} windows`);
    for (const e of ENG) { const x = r.eng[e]; L.push(`  ${e.padEnd(6)} ${f(x.pnl).padStart(9)}  active windows ${String(x.n).padStart(4)}  fills ${String(x.fills).padStart(5)}  mean ${f(x.mean)}${x.se != null ? ' +/- ' + (2 * x.se).toFixed(2) : ''}`); }
    L.push(`  taker pairs seen ${r.opps}, taker fills ${r.cnt.matchedTaker}, killed ${r.cnt.rejectedTaker}, maker posted ${r.cnt.makerPosted}, filled ${r.cnt.makerFilled}, lone-leg windows ${r.cnt.lone}`);
    L.push(`  fill latency ms p50 ${r.lat.p50} p95 ${r.lat.p95} p99 ${r.lat.p99}   risk rejects ${JSON.stringify(r.rej)}`);
    L.push('', 'What to look at:'); for (const x of r.advice) L.push(`  [${x.lvl}] ${x.msg}`); return L.join('\n');
  }
}
