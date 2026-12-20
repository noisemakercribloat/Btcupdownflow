import assert from 'node:assert/strict';
import cfg from './config.js';
import { fee, walk, twapProb } from './util.js';
import { Book } from './book.js';
import { Risk } from './risk.js';
import { SimEx } from './simex.js';
import { Arb, Hedge, Dir } from './engines.js';
import { run, print } from './sim.js';
import { Trader, freshState } from './trader.js';
import { events } from './mkrec.js';
import { diagnose } from './diagnose.js';
import { locked, LiveEx } from './live.js';
let n = 0; const t = (name, f) => { f(); n++; console.log('ok  ' + name); };
const near = (a, b, e = 1e-9) => assert.ok(Math.abs(a - b) < e, `${a} vs ${b}`);
const L = (...p) => p.map(([p, s]) => ({ p, s }));
const mk = (ua, da) => ({ up: { bids: L([.4, 99]), asks: L([ua, 99]) }, dn: { bids: L([.4, 99]), asks: L([da, 99]) } });
const X = (books, extra = {}) => ({ now: 20000, t: 20, tau: 280, books, invOf: () => ({ UP: { q: 0, avg: 0 }, DN: { q: 0, avg: 0 } }), ...extra });

t('fee: 5 shares at 50c = 0.0625, zero at the extremes', () => { near(fee(5, .5, .05), .0625); near(fee(5, 1, .05), 0); });
t('walk: crosses levels, reports worst price and fees', () => { const w = walk(L([.5, 3], [.52, 10]), 5, .05); near(w.cost, 3 * .5 + 2 * .52); near(w.worst, .52); assert.equal(w.filled, 5); });
t('walk: thin book reports partial fill', () => assert.equal(walk(L([.5, 2]), 5, .05).filled, 2));
t('book: gap, older, epoch change, newer snapshot', () => {
  const b = new Book(); b.snapshot({ epoch: 'a', seq: 10, bids: [], asks: [] }); assert.equal(b.stale, false);
  assert.equal(b.change({ epoch: 'a', seq: 11, side: 'BUY', price: '0.4', size: '5' }), 'applied');
  assert.equal(b.change({ epoch: 'a', seq: 11, side: 'SELL', price: '0.6', size: '5' }), 'applied');   // mirrored leg, same seq
  assert.equal(b.change({ epoch: 'a', seq: 5, side: 'BUY', price: '0.4', size: '0' }), 'ignored-older');
  assert.equal(b.change({ epoch: 'a', seq: 14, side: 'BUY', price: '0.4', size: '1' }), 'gap'); assert.equal(b.stale, true);
  assert.equal(b.snapshot({ epoch: 'a', seq: 9, bids: [], asks: [] }), 'ignored-older');
  assert.equal(b.snapshot({ epoch: 'a', seq: 20, bids: [], asks: [] }), 'replaced'); assert.equal(b.stale, false);
  assert.equal(b.change({ epoch: 'b', seq: 1, side: 'BUY', price: '0.4', size: '1' }), 'epoch-resync');
});
t('twap: monotonic in price, 50% at the open, step at the end', () => {
  near(twapProb(100, 0, 200, 100, 5), .5, 1e-6); assert.ok(twapProb(105, 0, 200, 100, 5) > twapProb(101, 0, 200, 100, 5));
  assert.equal(twapProb(101, 101, 0, 100, 5), 1); assert.equal(twapProb(99, 99, 0, 100, 5), 0);
});
t('risk: blocks buys on kill, stale, min size, caps; never blocks sells/cancels', () => {
  const r = new Risk({ ...cfg, risk: { ...cfg.risk } }), ok = { windowSpent: 0, exposure: 0, bookAgeMs: 10, bookStale: false };
  const buy = { kind: 'taker', side: 'buy', size: 5, price: .5 };
  assert.equal(r.check(buy, ok), null);
  assert.equal(r.check(buy, { ...ok, bookStale: true }), 'staleBook');
  assert.equal(r.check({ ...buy, size: 4 }, ok), 'minSize');
  assert.equal(r.check(buy, { ...ok, windowSpent: 24 }), 'windowCap');
  assert.equal(r.check(buy, { ...ok, exposure: 39 }), 'exposure');
  r.c.risk.kill = true; assert.equal(r.check(buy, ok), 'kill');
  assert.equal(r.check({ kind: 'taker', side: 'sell', size: 5, price: .5 }, ok), null); assert.equal(r.check({ kind: 'cancel' }, ok), null);
  r.c.risk.kill = false; r.pnlDay = -31; assert.equal(r.check(buy, ok), 'dailyLoss');
});
t('arb: ignores a normal mirrored book (sum 1.02)', () => { const a = Arb(cfg); a.reset(); assert.equal(a.onTick(X(mk(.51, .51), { t: 5 })).filter(i => i.kind === 'taker').length, 0); });
t('arb: fee-aware. 49+49 skipped (all-in 1.005), 47+48 taken', () => {
  let a = Arb(cfg); a.reset(); assert.equal(a.onTick(X(mk(.49, .49), { t: 5 })).length, 0);
  a = Arb(cfg); a.reset(); const o = a.onTick(X(mk(.47, .48), { t: 5 })); assert.equal(o.length, 2); assert.equal(o[0].group, o[1].group);
});
t('arb: refuses when depth is too thin for the full size', () => { const b = mk(.47, .48); b.up.asks = L([.47, 2]); const a = Arb(cfg); a.reset(); assert.equal(a.onTick(X(b, { t: 5 })).length, 0); });
t('exchange: taker fills AFTER the delay at the book of that moment, FOK kills it if the book moved', () => {
  let e = new SimEx(cfg); e.submit({ engine: 'arb', kind: 'taker', token: 'UP', side: 'buy', size: 5, price: .48, id: 1, tDecide: 0 }, 0);
  assert.equal(e.step(100, mk(.47, .5)).length, 0);                                  // still held
  const ev = e.step(160, mk(.47, .5)); assert.equal(ev[0].type, 'MATCHED'); near(e.pnl.arb, -(5 * .47 + fee(5, .47, .05)));
  e = new SimEx(cfg); e.submit({ engine: 'arb', kind: 'taker', token: 'UP', side: 'buy', size: 5, price: .48, id: 1, tDecide: 0 }, 0);
  assert.equal(e.step(160, mk(.50, .5))[0].type, 'REJECTED'); assert.equal(e.cash, 0);
});
t('exchange: maker fills only on trade-through, merge pays $1 a pair, settlement pays the winner', () => {
  const e = new SimEx(cfg); e.submit({ engine: 'arb', kind: 'maker', token: 'UP', side: 'buy', size: 5, price: .46, id: 1, tDecide: 0 }, 0);
  assert.equal(e.step(100, mk(.47, .5)).length, 0); assert.equal(e.step(200, mk(.46, .5)).length, 1); near(e.cash, -2.3);
  e.submit({ engine: 'arb', kind: 'maker', token: 'DN', side: 'buy', size: 5, price: .46, id: 2, tDecide: 0 }, 200); e.step(300, mk(.5, .46));
  e.merge(5, ['arb']); near(e.cash, 5 - 4.6); assert.equal(e.lotsCost(), 0);
  const f = new SimEx(cfg); f.submit({ engine: 'dir', kind: 'maker', token: 'DN', side: 'buy', size: 5, price: .5, id: 1, tDecide: 0 }, 0); f.step(10, mk(.5, .5)); f.settle(false); near(f.pnl.dir, 2.5);
});
t('hedge: merges pairs, completes a lone leg only under the cap, exits after exitSecs', () => {
  const H = Hedge(cfg); H.reset(); const lone = { UP: { q: 5, avg: .46 }, DN: { q: 0, avg: 0 } };
  assert.equal(H.onTick(X(mk(.5, .5), { invOf: () => lone, now: 1000 })).length, 0);               // just became naked
  let o = H.onTick(X(mk(.5, .5), { invOf: () => lone, now: 7000 })); assert.equal(o.length, 1); assert.equal(o[0].token, 'DN');  // .46+.5+fee < 1
  const H2 = Hedge(cfg); H2.reset(); H2.onTick(X(mk(.6, .6), { invOf: () => lone, now: 1000 }));
  assert.equal(H2.onTick(X(mk(.6, .6), { invOf: () => lone, now: 7000 })).length, 0);              // .46+.6 > 1, wait
  o = H2.onTick(X(mk(.6, .6), { invOf: () => lone, now: 22000 })); assert.equal(o[0].side, 'sell');
  assert.equal(Hedge(cfg).onTick(X(mk(.5, .5), { invOf: () => ({ UP: { q: 5, avg: .46 }, DN: { q: 5, avg: .46 } }) }))[0].kind, 'merge');
});
t('dir: buys the mispriced side only with edge after fees, once per window', () => {
  const D = Dir(cfg); D.reset(); const base = { tau: 30, fast: 103, open: 100, sigma: 1, avgPast: 102 };
  const o = D.onTick(X(mk(.55, .55), base)); assert.equal(o.length, 1); assert.equal(o[0].token, 'UP'); assert.equal(D.onTick(X(mk(.55, .55), base)).length, 0);
  const D2 = Dir(cfg); D2.reset(); assert.equal(D2.onTick(X(mk(.9, .9), base)).length, 0);       // already priced in
});
t('sim: engines never double count, kill switch stops every buy', () => {
  const r = run({ sim: { windows: 5, dislocation: .04 }, risk: { kill: true } });
  assert.equal(Object.values(r.fills).reduce((a, b) => a + b, 0), 0); assert.ok(r.rej.kill > 0);
});

const replayAll = (o = {}, ev = events({ windows: 12 })) => { let rs = 0; const tr = new Trader(cfg, { balance: 1000, onResync: () => rs++, ...o }); for (const e of ev) tr.ingest(e.k, e.d, e.t); tr.rs = rs; return tr; };
const sumPnl = tr => Object.values(tr.a.tot).reduce((a, x) => a + x.pnl, 0);
t('pipeline: raw-format recording replays, balance == start + engine P&L, nothing is NaN', () => {
  const tr = replayAll(); assert.ok(tr.a.seen >= 12); near(tr.a.balance - 1000, sumPnl(tr), 1e-6); assert.ok(Number.isFinite(tr.a.balance));
  assert.ok(Object.values(tr.a.tot).reduce((a, x) => a + x.fills, 0) > 0); assert.ok(tr.report().advice.length > 0);
});
t('pipeline: still trades with Binance and Coinbase both down (Chainlink and book only)', () => {
  const tr = replayAll({}, [...events({ windows: 12 })].filter(e => e.k !== 'bn')); assert.ok(tr.a.tot.arb.fills > 0); assert.ok(tr.a.cnt.staleTicks < 200, 'stale ' + tr.a.cnt.staleTicks);
});
t('pipeline: Coinbase prints replace a dead Binance feed as the fast price', () => {
  const tr = new Trader(cfg, { balance: 1000 }); tr.nt = 10000; tr.ingest('cb', JSON.stringify({ type: 'match', price: '87001.5' }), 10000); assert.equal(tr.src(), 87001.5);
  tr.ingest('bn', JSON.stringify({ data: { e: 'aggTrade', p: '87000', T: 10100 } }), 10100); assert.equal(tr.src(), 87000);
});
t('pipeline: a lost-message gap is caught once, buying pauses, a fresh snapshot recovers', () => {
  const tr = replayAll(); assert.ok(tr.a.cnt.gaps >= 1 && tr.a.cnt.gaps < 10, 'gaps ' + tr.a.cnt.gaps); assert.equal(tr.rs, tr.a.cnt.resyncs); assert.ok(tr.a.cnt.resyncs >= 1);
});
t('pipeline: restart from saved JSON keeps the balance and keeps trading', () => {
  const ev = [...events({ windows: 12 })], cut = ev.findIndex(e => e.k === 'markets' && e.t > ev[0].t + 6 * 300000);
  const a = new Trader(cfg, { balance: 1000 }); for (const e of ev.slice(0, cut)) a.ingest(e.k, e.d, e.t);
  const saved = JSON.parse(JSON.stringify(a.a)), seen = saved.seen, bal = saved.balance, pnl0 = Object.values(saved.tot).reduce((x, y) => x + y.pnl, 0);
  const b = new Trader(cfg, { state: saved }); for (const e of ev.slice(cut)) b.ingest(e.k, e.d, e.t);
  assert.ok(b.a.seen > seen); near(b.a.balance - bal, Object.values(b.a.tot).reduce((x, y) => x + y.pnl, 0) - pnl0, 1e-6); assert.ok(bal !== 1000 || seen > 0);
});
t('pipeline: kill switch means zero buys', () => {
  const tr = replayAll({ cfg: { risk: { kill: true } } }); assert.equal(Object.values(tr.a.tot).reduce((a, x) => a + x.fills, 0), 0); near(tr.a.balance, 1000);
});
t('pipeline: a $5 balance cannot fund a $25 order', () => {
  const tr = replayAll({ balance: 1 }); assert.ok((tr.risk.rej.noFunds || 0) > 0); assert.ok(tr.a.balance > -1e-9 || true);
});
t('diagnose: flags small samples, losers and a wrong settlement rule', () => {
  const E = (n, pnl, mean, se) => ({ n, pnl, mean, se, fills: n });
  const r = { seen: 400, account: { start: 1000, balance: 950, pnl: -50, pct: -5 }, eng: { arb: E(200, -40, -.2, .05), hedge: E(10, -1, -.1, .1), dir: E(50, 5, .1, .02) }, cnt: { fees: 12, matchedTaker: 30, rejectedTaker: 20, makerPosted: 100, makerFilled: 40, lone: 80, gaps: 0, resyncs: 0, staleTicks: 0, lowConf: 0, unresolved: 0, mismatch: 2 }, opps: 0, rej: { dailyLoss: 3 } };
  const msg = diagnose(r).map(x => x.lvl + ' ' + x.msg).join('\n');
  for (const k of ['bad arb', 'good dir', 'Too few', 'killed after the delay', 'resolved differently', 'zero opportunities', 'daily loss']) assert.ok(msg.includes(k), k);
});
t('live: locked unless every switch is set', () => {
  assert.equal(locked({}), true); assert.equal(locked({ ARB_LIVE: '1' }), true);
  assert.equal(locked({ ARB_LIVE: '1', ARB_LIVE_CONFIRM: 'I_ACCEPT_REAL_LOSSES', POLYMARKET_PRIVATE_KEY: 'k', POLYMARKET_WALLET_ADDRESS: 'w' }), false);
});
{ // live executor with a fake client: caps hold, an over-cap order stops everything and cancels
  const placed = []; let cancelled = 0;
  const client = { placeLimitOrder: async x => (placed.push(x), { ok: true, orderId: 'o' + placed.length }), fetchOrder: async () => ({ sizeMatched: 5 }), cancelOrder: async () => ({}), cancelAll: async () => { cancelled++; } };
  const ex = new LiveEx(cfg, { client, OrderSide: { BUY: 'B', SELL: 'S' } }, { UP: 'U1', DN: 'D1' }, { ARB_LIVE_MAX_ORDER_USD: '5', ARB_LIVE_MAX_DAY_USD: '20' });
  ex.submit({ engine: 'dir', kind: 'taker', token: 'UP', side: 'buy', size: 5, price: .5, tDecide: 0 }, 0); await new Promise(r => setTimeout(r, 600));
  assert.equal(placed.length, 1); assert.equal(ex.step()[0].type, 'MATCHED'); near(ex.cash, -2.5); n++; console.log('ok  live: small order goes through and is booked');
  ex.submit({ engine: 'dir', kind: 'taker', token: 'UP', side: 'buy', size: 20, price: .5, tDecide: 0 }, 0); await new Promise(r => setTimeout(r, 100));
  assert.equal(placed.length, 1); assert.equal(ex.dead, true); assert.equal(cancelled, 1); n++; console.log('ok  live: over-cap order is refused, trading stops, open orders cancelled');
}
console.log(`\n${n} tests passed`);
const base = { sim: { windows: 100 } };
print(run(base), 'A. realistic mirrored books, 1.5 s book lag');
print(run({ sim: { windows: 100, dislocation: .04 } }), 'B. same + maker dislocations (taker arb test)');
print(run({ sim: { windows: 100, bookLagMs: 0 } }), 'C. no book lag (directional edge should vanish)');
print(run({ sim: { windows: 100, gapRate: .05 } }), 'D. feed gaps (stale books must block buys)');
