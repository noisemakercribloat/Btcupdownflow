// The only path from strategies to the exchange. Pair legs (same group) go out together or not at all.
export class Executor {
  constructor(ex, risk) { this.ex = ex; this.risk = risk; this.id = 0; this.sent = {}; }
  submit(list, x, now) {
    const groups = {}, accepted = [];
    for (const i of list) { const k = i.group || ('s' + Math.random()); (groups[k] = groups[k] || []).push(i); }
    for (const legs of Object.values(groups)) {
      const save = { s: x.windowSpent, e: x.exposure }; let bad = false;
      for (const i of legs) {
        if (this.risk.check(i, x)) { bad = true; break; }
        if (i.side === 'buy' && (i.kind === 'taker' || i.kind === 'maker')) { x.windowSpent += i.size * i.price; x.exposure += i.size * i.price; }
      }
      if (bad) { x.windowSpent = save.s; x.exposure = save.e; continue; }
      for (const i of legs) { i.id = ++this.id; i.tDecide = now; this.sent[i.engine] = (this.sent[i.engine] || 0) + 1; this.ex.submit(i, now); accepted.push(i); }
    }
    return accepted;
  }
}
