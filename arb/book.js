// Local order book with NEX epoch/seq cursor. Any doubt marks the book stale, and stale books block all buys.
export class Book {
  constructor() { this.epoch = null; this.seq = -1; this.bids = new Map(); this.asks = new Map(); this.stale = true; }
  snapshot(m) { // m: {epoch, seq, bids:[{price,size}], asks:[...]}
    if (m.epoch && this.epoch === m.epoch && m.seq < this.seq) return 'ignored-older';
    this.epoch = m.epoch || null; this.seq = m.seq ?? -1;
    this.bids = new Map(m.bids.map(x => [x.price, +x.size])); this.asks = new Map(m.asks.map(x => [x.price, +x.size]));
    this.stale = false; return 'replaced';
  }
  change(c) { // c: {epoch, seq, side:'BUY'|'SELL', price, size}
    if (c.epoch == null) return this.apply(c, 'applied-unseq');          // pre-NEX or unsequenced message
    if (this.epoch == null || c.epoch !== this.epoch) { this.stale = true; return 'epoch-resync'; }
    if (c.seq < this.seq) return 'ignored-older';
    if (c.seq > this.seq + 1) { this.stale = true; return 'gap'; }   // mirrored legs share a seq, so equal is fine
    this.seq = c.seq; return this.apply(c, 'applied');
  }
  apply(c, tag) { const M = c.side === 'BUY' ? this.bids : this.asks; if (+c.size > 0) M.set(c.price, +c.size); else M.delete(c.price); return tag; }
  levels(side) { const M = side === 'bids' ? this.bids : this.asks;
    return [...M].map(([p, s]) => ({ p: +p, s })).sort((a, b) => side === 'bids' ? b.p - a.p : a.p - b.p); }
}
