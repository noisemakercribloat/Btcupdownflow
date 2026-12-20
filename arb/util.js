export const fee = (sh, p, rate) => sh * rate * p * (1 - p);
// Walk one side of a book for `size` shares. Returns shares filled, cost, taker fees and the worst price touched.
export function walk(levels, size, rate) {
  let rem = size, cost = 0, fees = 0, worst = null;
  for (const l of levels) {
    if (rem <= 1e-9) break;
    const t = Math.min(rem, l.s);
    cost += t * l.p; fees += fee(t, l.p, rate); rem -= t; worst = l.p;
  }
  return { filled: size - rem, cost, fees, worst };
}
const erf = x => { const s = Math.sign(x); x = Math.abs(x); const t = 1 / (1 + 0.3275911 * x);
  return s * (1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x)); };
export const Phi = z => 0.5 * (1 + erf(z / Math.SQRT2));
// P(60s TWAP at close >= open price). tau = seconds to close, avgPast = mean price already inside the TWAP window.
export function twapProb(S, avgPast, tau, open, sigma, W = 60) {
  let mean, sd;
  if (tau >= W) { mean = S; sd = sigma * Math.sqrt((tau - W) + W / 3); }
  else { const w = tau / W; mean = (1 - w) * avgPast + w * S; sd = w * sigma * Math.sqrt(tau / 3); }
  if (sd < 1e-9) return mean >= open ? 1 : 0;
  return Phi((mean - open) / sd);
}
