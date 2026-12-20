// Live WebSocket feeds shared by the recorder and the paper trader. Each socket reconnects itself and is reopened if it goes silent.
// Needs Node 22+ (global WebSocket). onMsg(kind, rawString, receiveTimeMs); kinds: pm, cl, bn.
export function connectFeeds(onMsg, getIds) {
  const st = { pm: 0, cl: 0, bn: 0 }, last = { pm: 0, cl: 0, bn: 0 }, socks = {};
  const mk = (name, url, onopen, ping, every) => {
    const go = () => {
      const w = socks[name] = new WebSocket(url);
      w.onopen = () => { st[name] = 1; last[name] = Date.now(); onopen && onopen(w); w.__p = ping && setInterval(() => w.readyState === 1 && w.send(ping), every); };
      w.onmessage = e => { last[name] = Date.now(); onMsg(name, String(e.data), last[name]); };
      w.onclose = () => { st[name] = 0; clearInterval(w.__p); setTimeout(go, 1000); };
      w.onerror = () => { try { w.close(); } catch {} };
    };
    go();
  };
  mk('bn', 'wss://fstream.binance.com/stream?streams=btcusdt@aggTrade', null);
  mk('cl', 'wss://ws-live-data.polymarket.com', w => w.send(JSON.stringify({ action: 'subscribe', subscriptions: [{ topic: 'crypto_prices_chainlink', type: '*', filters: '{"symbol":"btc/usd"}' }] })), 'PING', 5000);
  mk('pm', 'wss://ws-subscriptions-clob.polymarket.com/ws/market', w => { const ids = getIds(); if (ids.length) w.send(JSON.stringify({ assets_ids: ids, type: 'market' })); }, 'PING', 5000);
  setInterval(() => { for (const k of Object.keys(socks)) if (st[k] && Date.now() - last[k] > 20000) { try { socks[k].close(); } catch {} } }, 5000);
  return { st, last, reopen: name => { try { socks[name].close(); } catch {} } };
}
