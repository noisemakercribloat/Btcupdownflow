// Every order passes here. Buys are blocked by kill switch, loss limit, caps, stale books. Cancels, sells and merges always pass.
export class Risk {
  constructor(c) { this.c = c; this.pnlDay = 0; this.rej = {}; }
  check(i, x) {
    const r = this.c.risk, no = m => (this.rej[m] = (this.rej[m] || 0) + 1, m);
    if (i.kind !== 'taker' && i.kind !== 'maker' || i.side !== 'buy') return null;
    if (r.kill) return no('kill');
    if (this.pnlDay <= -r.dailyLoss) return no('dailyLoss');
    if (i.size < this.c.minShares - 1e-9) return no('minSize');
    if (i.price < 0.02 || i.price > 0.98) return no('priceBand');
    if (x.bookStale || x.bookAgeMs > r.staleMs) return no('staleBook');
    const cost = i.size * i.price;
    if (x.balance != null && cost > x.balance) return no('noFunds');
    if (x.windowSpent + cost > r.perWindowSpend) return no('windowCap');
    if (x.exposure + cost > r.maxExposure) return no('exposure');
    return null;
  }
}
