import { walk } from './util.js';
// Paper exchange. Taker orders are held takerDelayMs and then fill-or-kill against the book as it is THEN.
// Maker bids fill only on trade-through (best ask <= our bid): no queue luck, so fills are conservative.
export class SimEx {
  constructor(c) { this.c = c; this.lots = { UP: [], DN: [] }; this.pend = []; this.rest = []; this.pnl = {}; this.cash = 0; this.fees = 0; this.bought = 0; this.ev = []; }
  add(e, v) { this.pnl[e] = (this.pnl[e] || 0) + v; this.cash += v; }
  inv(owners) {
    const o = { UP: { q: 0, c: 0, avg: 0 }, DN: { q: 0, c: 0, avg: 0 } };
    for (const k of ['UP', 'DN']) { for (const l of this.lots[k]) if (!owners || owners.includes(l.eng)) { o[k].q += l.q; o[k].c += l.q * l.u; } o[k].avg = o[k].q ? o[k].c / o[k].q : 0; }
    return o;
  }
  reserved() { return [...this.rest, ...this.pend].filter(o => o.side === 'buy').reduce((a, o) => a + o.size * o.price, 0); }
  lotsCost() { const a = this.inv(); return a.UP.c + a.DN.c; }
  submit(i, now) {
    if (i.kind === 'taker') this.pend.push({ ...i, due: now + this.c.takerDelayMs + this.c.netMs });
    else if (i.kind === 'maker') this.rest.push({ ...i, live: now + this.c.netMs });
    else if (i.kind === 'cancel') this.rest = this.rest.filter(o => o.engine !== i.engine);
    else if (i.kind === 'merge') this.merge(i.size, i.owners);
  }
  take(k, n, owners) { const out = []; for (const l of this.lots[k]) { if (n <= 1e-9) break; if (owners && !owners.includes(l.eng)) continue; const t = Math.min(n, l.q); out.push({ eng: l.eng, q: t, u: l.u }); l.q -= t; n -= t; } this.lots[k] = this.lots[k].filter(l => l.q > 1e-9); return out; }
  merge(n, owners) {
    const inv = this.inv(owners); n = Math.min(n, inv.UP.q, inv.DN.q); if (n < 1e-9) return;
    for (const l of this.take('UP', n, owners)) this.add(l.eng, l.q * 0.5);
    for (const l of this.take('DN', n, owners)) this.add(l.eng, l.q * 0.5);   // $1 per pair, split evenly between lot owners
  }
  step(now, books) {
    const out = [], keep = [];
    for (const o of this.pend) { if (o.due > now) { keep.push(o); continue; } out.push(this.fillTaker(o, now, books)); }
    this.pend = keep;
    const rest = [];
    for (const o of this.rest) {
      const b = books[o.token === 'UP' ? 'up' : 'dn'];
      if (o.live <= now && b.asks[0] && b.asks[0].p <= o.price + 1e-9) {
        this.add(o.engine, -o.price * o.size); this.bought += o.price * o.size; this.lots[o.token].push({ eng: o.engine, q: o.size, u: o.price });
        out.push({ type: 'MATCHED', ...o, avg: o.price, fee: 0, latency: now - o.tDecide });
      } else rest.push(o);
    }
    this.rest = rest; this.ev.push(...out); return out;
  }
  fillTaker(o, now, books) {
    const b = books[o.token === 'UP' ? 'up' : 'dn'], r = this.c.feeRate;
    if (o.side === 'buy') {
      const w = walk(b.asks, o.size, r);
      if (w.filled < o.size - 1e-9 || w.worst > o.price + 1e-9) return { type: 'REJECTED', ...o };
      const cost = w.cost + w.fees; this.add(o.engine, -cost); this.fees += w.fees; this.bought += cost;
      this.lots[o.token].push({ eng: o.engine, q: o.size, u: cost / o.size });
      return { type: 'MATCHED', ...o, avg: w.cost / o.size, fee: w.fees, latency: now - o.tDecide };
    }
    const w = walk(b.bids, o.size, r);
    if (w.filled < o.size - 1e-9 || w.worst < o.price - 1e-9) return { type: 'REJECTED', ...o };
    this.fees += w.fees; this.add(o.engine, -w.fees);
    const lots = this.take(o.token, o.size, o.owners), tot = lots.reduce((a, l) => a + l.q, 0) || 1;
    for (const l of lots) this.add(l.eng, w.cost * l.q / tot);
    return { type: 'MATCHED', ...o, avg: w.cost / o.size, fee: w.fees, latency: now - o.tDecide };
  }
  settle(upWins) {
    for (const k of ['UP', 'DN']) for (const l of this.lots[k]) this.add(l.eng, (k === 'UP') === upWins ? l.q : 0);
    this.lots = { UP: [], DN: [] }; this.rest = []; this.pend = [];
  }
}
