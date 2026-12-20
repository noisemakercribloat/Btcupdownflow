// Live WebSocket feeds shared by the recorder and the paper trader. Each socket reconnects itself, rotates through fallback URLs
// when a connection never delivers anything, and keeps diagnostics (close codes, first message) so a dead feed explains itself.
// Needs Node 22+ (global WebSocket). onMsg(kind, rawString, receiveTimeMs); kinds: pm, cl, bn, cb.
export function connectFeeds(onMsg, getIds) {
  const st = { pm: 0, cl: 0, bn: 0, cb: 0 }, last = { pm: 0, cl: 0, bn: 0, cb: 0 }, socks = {}, diag = {};
  const mk = (name, urls, onopen, ping, every) => {
    urls = [].concat(urls); let ui = 0;
    const d = diag[name] = { url: '', opens: 0, msgs: 0, closes: 0, lastClose: null, lastError: null, sample: null };
    const go = () => {
      const url = d.url = urls[ui % urls.length]; let w;
      try { w = socks[name] = new WebSocket(url); } catch (e) { d.lastError = String(e.message || e); ui++; setTimeout(go, 3000); return; }
      w.__m = 0;
      w.onopen = () => { st[name] = 1; d.opens++; last[name] = Date.now(); onopen && onopen(w); w.__p = ping && setInterval(() => w.readyState === 1 && w.send(ping), every); };
      w.onmessage = e => { last[name] = Date.now(); d.msgs++; const s = String(e.data); if (++w.__m === 1) d.sample = s.slice(0, 240); onMsg(name, s, last[name]); };
      w.onclose = e => { st[name] = 0; clearInterval(w.__p); d.closes++; d.lastClose = { code: e.code, reason: String(e.reason || ''), at: Date.now() }; if (!w.__m) ui++; setTimeout(go, Math.min(1000 * d.closes, 5000)); };
      w.onerror = e => { d.lastError = String(e.message || e.error?.message || 'connection error'); try { w.close(); } catch {} };
    };
    go();
  };
  mk('bn', ['wss://fstream.binance.com/stream?streams=btcusdt@aggTrade', 'wss://stream.binance.com:9443/stream?streams=btcusdt@aggTrade', 'wss://data-stream.binance.vision/stream?streams=btcusdt@aggTrade'], null);
  mk('cb', 'wss://ws-feed.exchange.coinbase.com', w => w.send('{"type":"subscribe","product_ids":["BTC-USD"],"channels":["matches"]}'));
  mk('cl', 'wss://ws-live-data.polymarket.com', w => w.send(JSON.stringify({ action: 'subscribe', subscriptions: [{ topic: 'crypto_prices_chainlink', type: '*', filters: '{"symbol":"btc/usd"}' }] })), 'PING', 5000);
  mk('pm', 'wss://ws-subscriptions-clob.polymarket.com/ws/market', w => { const ids = getIds(); if (ids.length) w.send(JSON.stringify({ assets_ids: ids, type: 'market' })); }, 'PING', 5000);
  setInterval(() => { for (const k of Object.keys(socks)) if (st[k] && Date.now() - last[k] > 20000) { try { socks[k].close(); } catch {} } }, 5000);
  return { st, last, diag, reopen: name => { try { socks[name].close(); } catch {} } };
}
