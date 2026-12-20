// Turns the numbers into plain advice. Pure function of a report, used by the dashboard, the CLI report and tests.
export function diagnose(r) {
  const A = [], add = (lvl, msg) => A.push({ lvl, msg }), f = x => (x >= 0 ? '+' : '') + x.toFixed(2);
  const c = r.cnt, E = r.eng, seen = r.seen;
  if (seen < 100) add('info', `Only ${seen} windows seen so far. A day is 288. Treat everything below as noise until about 300.`);
  add(r.account.pnl >= 0 ? 'good' : 'warn', `Balance $${r.account.balance.toFixed(2)} from $${r.account.start.toFixed(2)} (${f(r.account.pnl)}, ${f(r.account.pct)}%). Fees paid so far $${c.fees.toFixed(2)}.`);
  for (const e of ['arb', 'hedge', 'dir']) {
    const x = E[e]; if (!x.n) { add('info', `${e}: no trades yet.`); continue; }
    const z = x.se ? x.mean / x.se : 0, tag = `${e}: ${x.n} active windows, ${f(x.pnl)} total, ${f(x.mean)} per window`;
    if (x.n < 30) add('info', `${tag}. Too few to judge (need 30+, ideally 100+).`);
    else if (z > 2) add('good', `${tag}. Positive beyond noise so far. Keep running before trusting it.`);
    else if (z < -2) add('bad', `${tag}. Losing beyond noise. Fix or switch it off.`);
    else add('info', `${tag}. Not distinguishable from zero yet.`);
  }
  if (seen >= 100 && !r.opps) add('info', 'Taker pair arb: zero opportunities. Expected on normal books (asks sum above $1). It stays on as a free watcher.');
  const tk = c.matchedTaker + c.rejectedTaker;
  if (tk >= 10 && c.rejectedTaker / tk > 0.3) add('warn', `${Math.round(100 * c.rejectedTaker / tk)}% of taker orders were killed after the delay. The book moves faster than the hold. Raise the required edge or trade smaller.`);
  if (c.makerPosted >= 20) {
    const fr = c.makerFilled / c.makerPosted;
    add(fr < 0.1 ? 'info' : 'info', `Maker bids: ${c.makerPosted} posted, ${Math.round(100 * fr)}% filled (trade-through only, so real fill rates are likely higher).`);
    if (c.lone / Math.max(1, seen) > 0.15 && E.arb.pnl + E.hedge.pnl < 0) add('warn', `Lone-leg windows: ${c.lone}. Maker pair loses to adverse selection. Try a lower bid (0.44), a later start, or an earlier cancel. Or turn the maker pair off.`);
  }
  if (E.hedge.n >= 30 && E.hedge.pnl < 0 && E.arb.pnl + E.hedge.pnl < E.arb.pnl) add('info', `Hedge costs ${f(E.hedge.pnl)}: that is the price of not holding naked legs. Lengthen the grace period if it is too high.`);
  if (E.dir.n >= 30 && E.dir.mean < 0) add('warn', 'Directional engine is losing live, so the book is not lagging Binance/Chainlink enough. Raise dir.minEdge or switch it off.');
  if (c.gaps) add('info', `${c.gaps} sequence gaps or epoch changes handled; ${c.resyncs} resubscribes. Buying was blocked each time until a fresh snapshot.`);
  if (c.staleTicks > 600) add('warn', `Buying was blocked for ${Math.round(c.staleTicks / 10)} s because a feed was stale or down. Check feed health.`);
  if (c.unresolved || c.lowConf) add('warn', `${c.lowConf} windows settled on thin Chainlink data. Their P&L is less reliable.`);
  if (c.mismatch) add('bad', `${c.mismatch} windows resolved differently than our TWAP estimate. Our settlement rule is wrong for those, fix before trusting P&L.`);
  if (r.rej.dailyLoss) add('warn', `The daily loss limit stopped buying ${r.rej.dailyLoss} times.`);
  if (r.rej.noFunds) add('warn', 'Ran out of balance for new orders.');
  return A;
}
