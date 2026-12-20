// Safe smoke test for live access: one minimum-size post-only bid at one tick, read it back, cancel it. Spends nothing unless it fills (it should not).
import { connect } from './live.js';
const base = process.env.BASE || `http://localhost:${process.env.PORT || 3000}`;
const { client, OrderSide } = await connect();
const m = (await (await fetch(base + '/api/terminal/markets')).json()).markets.find(x => x.h === 5);
if (!m) throw new Error('no live 5m market found');
const r = await client.placeLimitOrder({ assetId: m.up, side: OrderSide.BUY, price: 0.01, size: 5, postOnly: true });
console.log('place ->', r); if (!r.ok) process.exit(1);
console.log('read  ->', (await client.fetchOrder({ orderId: r.orderId })).status);
console.log('cancel->', await client.cancelOrder({ orderId: r.orderId }));
