# BTC FLOW (BTC Up/Down Predictor)
Node backend (no dependencies, Node 18+) + dashboard. `npm start`, open http://localhost:3000. `npm test` checks the model.

| Module | Role |
|---|---|
| `server/polymarket.js` | Scanner + contract intelligence: finds current/upcoming `btc-updown-{5,15}m-{ts}` markets via Gamma, reads rules and resolution source, polls CLOB midpoint |
| `server/data.js` | Binance 1m candles (with taker volume) and order-book imbalance |
| `server/model.js` | Baseline probability: z = ln(price/reference) ÷ (σ·√time left), plus a bounded flow/momentum tilt (RSI/MACD/EMA/VWAP, volume delta, book imbalance). Returns NO SIGNAL when evidence is weak |
| `server/ledger.js` | Freezes an early and a ~1-minute-before-expiry prediction per contract, settles it, scores accuracy and Brier vs Polymarket's price (`data/ledger.json`) |
| `server/server.js` | `/api/state`, `/api/ledger`, static dashboard |

Pre-market: upcoming contracts show a near-50/50 estimate; once the window opens the reference is set and the live model takes over.

Resolution (confirmed from live contract rules): Up if Chainlink BTC/USD 60s TWAP at window end >= TWAP at window start. The model uses a Binance proxy for the start TWAP and forecasts the end TWAP (in the last minute, part is already locked in), with a basis-noise floor.

Known gaps (next milestones): the reference is a Binance proxy, not the real Chainlink stream (second-level Binance trades or the Chainlink feed would tighten it); no implied-vol input; 5m and 15m share one model; no backtester beyond the live ledger. Hosting needs a long-running Node host (Railway, Render, Fly), not static Vercel. The previous page is kept as `calm.html`.


## BTC FLOW 2.0 (this update)
`index.html` is now the BTC FLOW screen: two published signals (5 and 15 minutes: **ENTER UP / ENTER DOWN / CAUTION / AVOID**), a shared "Next Update" countdown, BTC/USDT chart (1h/4h/1D/1W), and Confidence / Market Sentiment / Risk Level. The gear opens signal reasons, data health and track record. The old dashboard is `advanced.html`; `calm.html` is unchanged. The frontend only displays decisions made by the backend.

| New module | Role |
|---|---|
| `server/tradeflow.js` | Executed buying/selling pressure from Binance aggTrades (10/30/60s buy ratio, CVD, volume acceleration) |
| `server/fusion.js` | Price, flow and sentiment engines combined in logit space; missing engines are dropped, conflicts flagged |
| `server/calibration.js` | Platt scaling per horizon, fitted from the ledger, accepted only if it beats raw Brier on later unseen contracts (needs 100+ settled) |
| `server/risk.js` | Risk governor: stale data, no reference, near-50/50, no edge, wide spread, thin book, engine conflict. All thresholds in one `CFG` (untuned priors) |
| `server/signal.js` | Signal manager: see "Confluence and signal timing" below |
| `server/health.js`, `server/chart.js` | Feed health with structured issues; chart data |

API (old `/api/state` and `/api/ledger` kept): `/api/signals`, `/api/signals/history`, `/api/health`, `/api/engines`, `/api/performance`, `/api/markets`, `/api/models`, `/api/chart?range=1h|4h|1D|1W`.

Fixes from the review: sentiment forecast interval 210s -> 240s; settlement provenance (Binance-candle fallback is labelled `PROXY` and excluded from stats); ledger stats now report coverage and NO SIGNAL rate and score published signals separately; purge gap in the sentiment regression holdout; Polymarket API failures are recorded as structured errors instead of silently swallowed; duplicate signal records rejected; 35 deterministic tests (`npm test`).

Not built yet: real Chainlink reference feed (the reference is still a Binance proxy, shown as `PROXY_REFERENCE`), PostgreSQL (still JSON files), historical backtest/replay engine, candidate-model shadow mode and promotion, Qwen anomaly explanations. Fusion weights and risk thresholds are priors until the ledger has enough settled contracts.

## Qwen intelligence layer (optional)
`server/qwen.js` uses any OpenAI-compatible Chat Completions endpoint. Set (values come from your Qwen console; the key is region-specific, so use the matching base URL and the exact model ID):
```
QWEN_API_KEY=...
QWEN_BASE_URL=https://ap-southeast-1.maas.qwencloudapi.com/compatible-mode/v1   # Singapore example
QWEN_MODEL=<exact model id>
QWEN_EXTRA={"enable_thinking":false}   # optional extra body fields, JSON
```
It runs off the prediction path: a regime read every 2 min, and a 2-sentence explanation once per new SIGNAL. Output is JSON-validated against fixed enums, calls time out at 15 s, and 3 straight failures pause it for 5 min. It is never asked for UP/DOWN probabilities. With no env vars the dashboard simply omits AI panels.

## Deploy: Railway (backend) + Vercel (dashboard)
**1. Railway**
1. Push this folder to GitHub, then Railway → New Project → Deploy from repo. `railway.json` sets `npm start`.
2. Add a Volume (mount path `/data`) and set `DATA_DIR=/data`, otherwise the ledger is wiped on every deploy.
3. Optional Qwen variables: `QWEN_API_KEY`, `QWEN_BASE_URL`, `QWEN_MODEL`, `QWEN_EXTRA`.
4. Settings → Networking → Generate Domain, then check `https://<domain>/api/state` returns JSON.
5. Keep it at one replica: the ledger and scanner state live in that single process.

**2. Vercel**
1. Edit `vercel.json` and replace `YOUR-APP.up.railway.app` with your Railway domain.
2. Import the same repo into Vercel (Framework: Other, no build command). `.vercelignore` keeps the backend out.
3. The dashboard calls `/api/*` on its own domain and Vercel proxies it to Railway.

The AI layer works with any OpenAI-compatible provider (OpenAI: `QWEN_BASE_URL=https://api.openai.com/v1`, `QWEN_MODEL=<model id>`). The three variables are all required.

## Sentiment layer
`server/sentiment.js` averages the order-book money lean into one sample per 30s, forecasts the next-5m and next-15m sentiment every 4 min (long-run mean + learned persistence), and scores every forecast against what actually happened (error vs a "stays the same" baseline, plus whether it called BTC's direction). History persists in `DATA_DIR/sentiment.json`. Forecasts feed the 30¢-touch simulation as a drift.

Forecast method: a ridge regression over fast sentiment, slow (~30 min) sentiment, momentum and BTC's recent return is trained on the app's own history and used only if it beats the best naive baseline on held-out data; otherwise it falls back to mean + persistence. Strength (weak/moderate/strong) is measured against how much sentiment normally swings, so a strong call appears only when sentiment is unusual.

## Quant engine (shadow)
`server/quant.js`: Kalman, GARCH, HMM, Monte Carlo, Bayesian combiner. Compare at `/api/quant`; it does not drive signals yet.

## Confluence and signal timing
The 240s Signal Lock is gone: ENTER needs 10s of agreement, is withdrawn after 6s. `server/confluence.js` scores BTC direction for 5m/15m (`/api/confluence`), recorded in `confluence.json`.

## Touch risk (main screen)
`server/touch.js`: one frozen forecast per window of ONE side vs BOTH sides reaching 30c. Records in `touch.json`, scores at `/api/touch`.

## Terminal (`/terminal.html`)
Live order-flow screen modelled on aggr.trade and flowsurface. No signals or predictions, data only. Browser connects straight to the exchanges over WebSocket: Binance spot and USDT perp (trades, liquidations, mark price), Bybit, Coinbase, Polymarket CLOB book (live Up/Down bid and ask) and the Polymarket Chainlink BTC/USD stream. Chart candles (5s/15s/30s/1m) are built from raw trades, with buy/sell volume and CVD below, plus the price-to-beat lines for the live 5m and 15m windows. `server.js` only adds `/api/terminal/markets` (token ids and reference). `?sim=1` runs it on fake data to check the layout.

## Arb lab (`arb/` folder, `/arb.html`)
Three strategy engines (arbitrage, hedge, directional) share one risk manager and one executor. Strategies never send orders themselves.

Paper account on live data ($1,000 virtual):
1. On Railway set `ARB_PAPER=1` and `ARB_TOKEN=<a secret you choose>`. Node 22+ is required (package.json now says so). Keep your volume and `DATA_DIR`.
2. Redeploy, open `/arb.html`. The balance, equity curve, per-engine results, counters and a plain-language "what to look at" list update every 5 seconds.
3. State is saved every 20 seconds and on every settled window, so restarts resume the same account. The buttons stop buying, resume, or reset to $1,000 (they need `ARB_TOKEN`).
4. `ARB_RECORD=1` also saves the raw feeds (about hundreds of MB a day) so you can replay them with different settings: `npm run arb:replay -- data/arb-paper/raw/<day>.jsonl --set arb.makerBid=0.44 --set dir.on=0`.

Other commands: `npm run arb:test` (23 tests plus simulations), `npm run arb:sim`, `npm run arb:record`, `npm run arb:synth` (fake recording in the real message formats).

Live trading (`arb/live.js`) is locked and untested against the real exchange. Read its header, install `@polymarket/client viem` on the machine that runs it, and run `npm run arb:live-check` before anything else.
Simulated and paper profit depends on assumptions (maker fills only on trade-through, settlement on a 60 s Chainlink average, 150 ms taker delay). Check them against `arb/config.js` and Polymarket's docs.

## Chainlink feed (PolyBolt)

Polymarket retired the old RTDS price feed (`ws-live-data.polymarket.com`) and moved it to PolyBolt (`wss://ws-live-v2.polymarket.com/ws`). PolyBolt needs your CLOB API credentials and, for Chainlink prices, your Chainlink Data Streams key. Set these on the server (Railway), never in the browser:

`POLYMARKET_API_KEY`, `POLYMARKET_API_SECRET`, `POLYMARKET_API_PASSPHRASE`, `CHAINLINK_API_KEY`

Without the three CLOB values the Chainlink feed stays off. The paper trader keeps running on Binance and Coinbase, uses the market's own reference price as the window open, and waits for Polymarket's official outcome to settle. P&L is less reliable in that mode. Polymarket enforces the provider pin and Chainlink key from 2026-11-30, so the code already sends both.
