import { walk, fee, twapProb } from './util.js';
let grp = 0;
const bk = (x, t) => x.books[t === 'UP' ? 'up' : 'dn'];

// 1) Arbitrage: taker pair when ask(UP)+ask(DN)+fees <= 1-edge for the full size, plus a maker pair (bids on both sides, no fee).
export function Arb(c) {
  const a = c.arb; let done, posted, seen;
  return { name: 'arb', owners: ['arb'], stats: () => ({ opportunities: seen }),
    reset() { done = 0; posted = 0; seen = seen || 0; },
    onTick(x) {
      const out = []; if (!a.on || !x.books.up) return out;
      if (!done && x.tau > 8) {
        const u = walk(bk(x, 'UP').asks, a.size, c.feeRate), d = walk(bk(x, 'DN').asks, a.size, c.feeRate);
        if (u.filled >= a.size && d.filled >= a.size && (u.cost + u.fees + d.cost + d.fees) / a.size <= 1 - a.minEdge) {
          done = 1; seen++; const g = ++grp;
          for (const [t, w] of [['UP', u], ['DN', d]]) out.push({ engine: 'arb', kind: 'taker', token: t, side: 'buy', size: a.size, price: +(w.worst + c.tick).toFixed(4), group: g });
        }
      }
      if (!done && !posted && x.t >= a.makerStart && x.tau > a.makerCancelLeft) { posted = 1;
        for (const t of ['UP', 'DN']) out.push({ engine: 'arb', kind: 'maker', token: t, side: 'buy', size: a.size, price: a.makerBid }); }
      if (posted === 1 && x.tau <= a.makerCancelLeft) { posted = 2; out.push({ engine: 'arb', kind: 'cancel' }); }
      return out;
    } };
}

// 2) Hedge: merges complete pairs, completes a lone arb leg if the pair stays under the cap, else sells it after exitSecs.
export function Hedge(c) {
  const h = c.hedge; let since, busy;
  return { name: 'hedge', owners: ['arb', 'hedge'], reset() { since = null; busy = 0; },
    onTick(x) {
      const out = []; if (!h.on || !x.books.up) return out;
      const I = x.invOf(['arb', 'hedge']), pairs = Math.min(I.UP.q, I.DN.q);
      if (pairs >= c.minShares - 1e-9) out.push({ engine: 'hedge', kind: 'merge', size: pairs, owners: ['arb', 'hedge'] });
      const lone = I.UP.q > I.DN.q + 1e-9 ? 'UP' : I.DN.q > I.UP.q + 1e-9 ? 'DN' : null;
      if (!lone) { since = null; return out; }
      const diff = I[lone].q - I[lone === 'UP' ? 'DN' : 'UP'].q; if (diff < c.minShares - 1e-9) return out;
      if (since == null) since = x.now; if (x.now < busy) return out;
      const naked = (x.now - since) / 1000, other = lone === 'UP' ? 'DN' : 'UP';
      if (naked >= h.exitSecs) { const bid = bk(x, lone).bids[0];
        if (bid && bid.p >= h.exitMinBid) { busy = x.now + 1500; out.push({ engine: 'hedge', kind: 'taker', token: lone, side: 'sell', size: diff, price: bid.p - c.tick, owners: ['arb', 'hedge'] }); } }
      else if (naked >= h.grace) { const w = walk(bk(x, other).asks, diff, c.feeRate);
        if (w.filled >= diff && I[lone].avg + (w.cost + w.fees) / diff <= h.pairMaxSum) { busy = x.now + 1500; out.push({ engine: 'hedge', kind: 'taker', token: other, side: 'buy', size: diff, price: +(w.worst + c.tick).toFixed(4) }); } }
      return out;
    } };
}

// 3) Directional/latency: fair P(UP) from the fast Binance feed and the TWAP rule vs the book's ask. One entry per window.
export function Dir(c) {
  const d = c.dir; let entered;
  return { name: 'dir', owners: ['dir'], reset() { entered = 0; },
    onTick(x) {
      if (!d.on || entered || !x.books.up || x.tau > d.decideWithin || x.tau < d.stopEntry) return [];
      const pUp = twapProb(x.fast, x.avgPast, x.tau, x.open, x.sigma);
      for (const t of ['UP', 'DN']) {
        const ask = bk(x, t).asks[0]; if (!ask) continue;
        const lim = ask.p + c.tick, p = t === 'UP' ? pUp : 1 - pUp;
        if (lim > d.maxPrice || lim < d.minPrice) continue;
        if (p - lim - fee(1, lim, c.feeRate) < d.minEdge) continue;
        const size = Math.max(c.minShares, Math.floor(d.stake / lim)); entered = 1;
        return [{ engine: 'dir', kind: 'taker', token: t, side: 'buy', size, price: +lim.toFixed(4) }];
      }
      return [];
    } };
}
