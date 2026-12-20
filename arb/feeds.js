// Live WebSocket feeds shared by the recorder and the paper trader. Each socket reconnects itself, rotates through fallback URLs
// when a connection never delivers anything, and keeps diagnostics (close codes, first message) so a dead feed explains itself.
// Needs Node 22+ (global WebSocket). onMsg(kind, rawString, receiveTimeMs); kinds: pm, cl, bn, cb.
// 'cl' is Chainlink BTC/USD through Polymarket's PolyBolt service (the old RTDS feed at ws-live-data is gone). PolyBolt needs
// CLOB API credentials, and Chainlink streams also need your Chainlink Data Streams key. Env: POLYMARKET_API_KEY,
// POLYMARKET_API_SECRET, POLYMARKET_API_PASSPHRASE, CHAINLINK_API_KEY. Without the CLOB credentials the cl feed stays off
// (reported in feeds.off.cl) and the trader runs on Binance/Coinbase with the market's own reference price.
export function connectFeeds(onMsg, getIds) {
  const st = { pm: 0, cl: 0, bn: 0, cb: 0 }, last = { pm: 0, cl: 0, bn: 0, cb: 0 }, socks = {}, diag = {};
  const mk = (name, urls, onopen, ping, every, tap) => {
    urls = [].concat(urls); let ui = 0;
    const d = diag[name] = { url: '', opens: 0, msgs: 0, closes: 0, lastClose: null, lastError: null, sample: null };
    const go = () => {
      const url = d.url = urls[ui % urls.length]; let w;
      try { w = socks[name] = new WebSocket(url); } catch (e) { d.lastError = String(e.message || e); ui++; setTimeout(go, 3000); return; }
      w.__m = 0;
      w.onopen = () => { st[name] = 1; d.opens++; last[name] = Date.now(); onopen && onopen(w); w.__p = ping && setInterval(() => w.readyState === 1 && w.send(ping), every); };
      w.onmessage = e => { last[name] = Date.now(); d.msgs++; const s = String(e.data); if (++w.__m === 1) d.sample = s.slice(0, 240); if (tap && tap(w, s, d)) return; onMsg(name, s, last[name]); };
      w.onclose = e => { st[name] = 0; clearInterval(w.__p); d.closes++; d.lastClose = { code: e.code, reason: String(e.reason || ''), at: Date.now() }; if (d.stop) return; if (!w.__m) ui++; setTimeout(go, Math.min(1000 * d.closes, 5000)); };
      w.onerror = e => { d.lastError = String(e.message || e.error?.message || 'connection error'); try { w.close(); } catch {} };
    };
    go();
  };
  mk('bn', ['wss://fstream.binance.com/stream?streams=btcusdt@aggTrade', 'wss://stream.binance.com:9443/stream?streams=btcusdt@aggTrade', 'wss://data-stream.binance.vision/stream?streams=btcusdt@aggTrade'], null);
  mk('cb', 'wss://ws-feed.exchange.coinbase.com', w => w.send('{"type":"subscribe","product_ids":["BTC-USD"],"channels":["matches"]}'));
  const env = process.env, cred = { apiKey: env.POLYMARKET_API_KEY, secret: env.POLYMARKET_API_SECRET, passphrase: env.POLYMARKET_API_PASSPHRASE };
  const clKey = env.CHAINLINK_API_KEY, off = { cl: !(cred.apiKey && cred.secret && cred.passphrase) };
  if (off.cl) diag.cl = { url: 'wss://ws-live-v2.polymarket.com/ws', opens: 0, msgs: 0, closes: 0, lastClose: null, sample: null,
    lastError: 'off: set POLYMARKET_API_KEY, POLYMARKET_API_SECRET and POLYMARKET_API_PASSPHRASE (plus CHAINLINK_API_KEY) to enable the Chainlink feed' };
  else mk('cl', 'wss://ws-live-v2.polymarket.com/ws',
    w => w.send(JSON.stringify({ op: 'auth', rid: 'a1', auth: cred, ...(clKey ? { chainlink_api_key: clKey } : {}) })), null, 0,
    // PolyBolt sends control frames (authed, subscribed, error) and data frames. Only data frames go to the trader.
    (w, s, d) => { let m; try { m = JSON.parse(s); } catch { return true; }
      if (m.op === 'authed') { w.send(JSON.stringify({ op: 'subscribe', rid: 's1', subscriptions: [{ channel: 'price.crypto', filter: { symbol: 'btcusd', provider: 'chainlink' } }] })); return true; }
      if (m.op) { if (m.op === 'error') { d.lastError = `${m.code || 'error'} ${m.message || ''}`.trim();
        // Bad credentials never fix themselves: stop retrying, mark the feed off so trading is not blocked on it.
        if (m.code === 'auth_invalid') { d.stop = true; off.cl = true; d.lastError += ' (credentials rejected, feed switched off until you fix the variables and redeploy)'; try { w.close(); } catch {} } } return true; }
      return !m.channel; });
  mk('pm', 'wss://ws-subscriptions-clob.polymarket.com/ws/market', w => { const ids = getIds(); if (ids.length) w.send(JSON.stringify({ assets_ids: ids, type: 'market' })); }, 'PING', 5000);
  setInterval(() => { for (const k of Object.keys(socks)) if (st[k] && Date.now() - last[k] > 20000) { try { socks[k].close(); } catch {} } }, 5000);
  return { st, last, diag, off, reopen: name => { try { socks[name].close(); } catch {} } };
}
