// All tunables in one place. Numbers marked (verify) come from docs/changelogs that change often:
// read feeRate from each market's feeSchedule and re-measure takerDelayMs on the live exchange.
export default {
  feeRate: 0.05,      // BTC 5m/15m taker rate (verify per market feeSchedule)
  tick: 0.01, minShares: 5,
  takerDelayMs: 150,  // crypto taker hold, planned 100 (verify)
  netMs: 5,           // one-way network + signing, set from measured p50 on the real server
  obsLagMs: 50,       // age of the book our engines see
  window: 300, stepMs: 50,
  risk: { dailyLoss: 30, perWindowSpend: 25, maxExposure: 40, staleMs: 8000, kill: false },
  arb: { on: true, size: 5, minEdge: 0.02, makerBid: 0.46, makerStart: 10, makerCancelLeft: 75 },
  hedge: { on: true, grace: 5, pairMaxSum: 1.0, exitSecs: 20, exitMinBid: 0.10 },
  dir: { on: true, stake: 5, decideWithin: 45, stopEntry: 3, minEdge: 0.05, maxPrice: 0.85, minPrice: 0.5 },
  sim: { sigma: 5, bookLagMs: 1500, dislocation: 0, dislocationRate: 0.02, gapRate: 0, seed: 1, windows: 100 },
};
