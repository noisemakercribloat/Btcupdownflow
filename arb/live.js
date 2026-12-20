// LIVE EXECUTION. LOCKED BY DEFAULT. WRITTEN FROM POLYMARKET'S DOCS AND NOT TESTED AGAINST THE REAL EXCHANGE.
// Run `npm run arb:live-check` first. Needs: npm i @polymarket/client viem   (not in package.json on purpose).
// Unlock requires ARB_LIVE=1 and ARB_LIVE_CONFIRM=I_ACCEPT_REAL_LOSSES, plus POLYMARKET_PRIVATE_KEY and POLYMARKET_WALLET_ADDRESS.
// Hard caps here are independent of the risk manager: ARB_LIVE_MAX_ORDER_USD (default 5), ARB_LIVE_MAX_DAY_USD (default 20).
// Takers are sent as marketable limit orders and cancelled after 400 ms if not fully filled (fill-or-kill emulation, so extra latency).
// On-chain merge and redeem are NOT automated: pairs are held to resolution.
export function locked(env = process.env) { return env.ARB_LIVE !== '1' || env.ARB_LIVE_CONFIRM !== 'I_ACCEPT_REAL_LOSSES' || !env.POLYMARKET_PRIVATE_KEY || !env.POLYMARKET_WALLET_ADDRESS; }
export async function connect(env = process.env) {
  if (locked(env)) throw new Error('live trading is locked (see the header of arb/live.js)');
  const { createSecureClient, OrderSide } = await import('@polymarket/client'); const { privateKey } = await import('@polymarket/client/viem');
  return { client: await createSecureClient({ wallet: env.POLYMARKET_WALLET_ADDRESS, signer: privateKey(env.POLYMARKET_PRIVATE_KEY) }), OrderSide };
}
const sleep = ms => new Promise(r => setTimeout(r, ms));
const day = { k: '', spent: 0 };
export class LiveEx {
  constructor(c, drv, assets, env = process.env) { this.c = c; this.d = drv; this.assets = assets; this.maxOrder = +env.ARB_LIVE_MAX_ORDER_USD || 5; this.maxDay = +env.ARB_LIVE_MAX_DAY_USD || 20;
    this.lots = { UP: [], DN: [] }; this.q = []; this.rest = []; this.pnl = {}; this.cash = 0; this.fees = 0; this.bought = 0; this.dead = false; }
  add(e, v) { this.pnl[e] = (this.pnl[e] || 0) + v; this.cash += v; }
  inv(owners) { const o = { UP: { q: 0, c: 0, avg: 0 }, DN: { q: 0, c: 0, avg: 0 } }; for (const k of ['UP', 'DN']) { for (const l of this.lots[k]) if (!owners || owners.includes(l.eng)) { o[k].q += l.q; o[k].c += l.q * l.u; } o[k].avg = o[k].q ? o[k].c / o[k].q : 0; } return o; }
  reserved() { return this.rest.reduce((a, o) => a + o.size * o.price, 0); }
  lotsCost() { const a = this.inv(); return a.UP.c + a.DN.c; }
  async fail(e) { this.dead = true; console.error('[arb-live] STOP', e?.message || e); try { await this.d.client.cancelAll(); } catch {} this.q.push({ type: 'REJECTED', kind: 'error', engine: 'live', tDecide: 0 }); }
  submit(i, now) { if (this.dead) return; this.run(i, now).catch(e => this.fail(e)); }
  async run(i, now) {
    const { client, OrderSide } = this.d, assetId = this.assets[i.token];
    if (i.kind === 'cancel') { for (const o of this.rest) await client.cancelOrder({ orderId: o.id }); this.rest = []; return; }
    if (i.kind === 'merge') return;                                            // not automated
    const usd = i.size * i.price, k = new Date().toISOString().slice(0, 10); if (day.k !== k) { day.k = k; day.spent = 0; }
    if (i.side === 'buy') { if (usd > this.maxOrder) throw new Error(`order $${usd.toFixed(2)} over cap`); if (day.spent + usd > this.maxDay) throw new Error('daily live cap reached'); day.spent += usd; }
    const r = await client.placeLimitOrder({ assetId, side: i.side === 'buy' ? OrderSide.BUY : OrderSide.SELL, price: i.price, size: i.size, postOnly: i.kind === 'maker' });
    if (!r.ok) { this.q.push({ type: 'REJECTED', ...i }); return; }
    if (i.kind === 'maker') { this.rest.push({ id: r.orderId, ...i }); this.watch(r.orderId, i); return; }
    await sleep(400); const o = await client.fetchOrder({ orderId: r.orderId }), got = +(o.sizeMatched ?? o.size_matched ?? 0);
    if (got < i.size) { try { await client.cancelOrder({ orderId: r.orderId }); } catch {} }
    this.book(i, got, i.price, now);
  }
  async watch(id, i) { for (let n = 0; n < 600 && !this.dead; n++) { await sleep(500); if (!this.rest.some(o => o.id === id)) return;
    const o = await this.d.client.fetchOrder({ orderId: id }), got = +(o.sizeMatched ?? o.size_matched ?? 0); if (got > 0) { this.rest = this.rest.filter(x => x.id !== id); this.book(i, got, i.price, Date.now()); return; } } }
  book(i, got, price, now) {   // conservative accounting: buys at the limit price, sells at the limit price. Reconcile against the wallet balance.
    if (got <= 0) { this.q.push({ type: 'REJECTED', ...i }); return; }
    if (i.side === 'buy') { this.add(i.engine, -got * price); this.bought += got * price; this.lots[i.token].push({ eng: i.engine, q: got, u: price }); }
    else { let n = got; for (const l of this.lots[i.token]) { const t = Math.min(n, l.q); l.q -= t; n -= t; this.add(l.eng, t * price); } this.lots[i.token] = this.lots[i.token].filter(l => l.q > 1e-9); }
    this.q.push({ type: 'MATCHED', ...i, avg: price, fee: 0, latency: Date.now() - (i.tDecide || now) });
  }
  step() { const o = this.q; this.q = []; return o; }
  settle(upWins) { for (const k of ['UP', 'DN']) for (const l of this.lots[k]) this.add(l.eng, (k === 'UP') === upWins ? l.q : 0); this.lots = { UP: [], DN: [] }; this.d.client.cancelAll().catch(() => {}); this.rest = []; }
}
