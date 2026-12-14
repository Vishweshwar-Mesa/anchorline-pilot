/**
 * Source-trust learning loop.
 * trust = max(0.10, (prior * K + wins) / (K + n)), K = 6.
 * A trade is a WIN for each source behind it if its return beat SPY over the same holding period (excess > 0).
 * One update moves a weight by at most 1/(K+n) <= 1/7 ~ 0.143 (< the 0.15 step limit).
 */
export const TRUST_K = 6;
export const TRUST_FLOOR = 0.1;
export const TRUST_IGNORE_BELOW = 0.3;
export const MAX_STEP = 0.15;

export function trustFrom(prior: number, n: number, wins: number): number {
  const t = (prior * TRUST_K + wins) / (TRUST_K + n);
  return Math.round(Math.max(TRUST_FLOOR, Math.min(1, t)) * 10_000) / 10_000;
}

export interface TrustUpdate {
  before: number;
  after: number;
  n: number;
  wins: number;
  win: boolean;
  step: number;
  stepOk: boolean;
}

export function updateTrust(s: { prior: number; trust: number; n: number; wins: number }, excessReturnPct: number): TrustUpdate {
  const win = excessReturnPct > 0;
  const n = s.n + 1;
  const wins = s.wins + (win ? 1 : 0);
  const after = trustFrom(s.prior, n, wins);
  const step = Math.abs(after - s.trust);
  return { before: s.trust, after, n, wins, win, step, stepOk: step <= MAX_STEP };
}

/** Loop health: failing if after 10 closed trades no weight moved by 0.03, or any single update moved > 0.15. */
export function loopHealth(x: { closedTrades: number; maxDriftFromPrior: number; maxSingleStep: number }): { status: "ok" | "failing" | "too_early"; detail: string } {
  if (x.maxSingleStep > MAX_STEP) return { status: "failing", detail: `one update moved a weight by ${x.maxSingleStep.toFixed(3)} (> ${MAX_STEP})` };
  if (x.closedTrades < 10) return { status: "too_early", detail: `${x.closedTrades} closed trades (judged after 10)` };
  if (x.maxDriftFromPrior < 0.03) return { status: "failing", detail: `after ${x.closedTrades} closed trades no weight moved by 0.03` };
  return { status: "ok", detail: `max drift from prior ${x.maxDriftFromPrior.toFixed(3)}, max single step ${x.maxSingleStep.toFixed(3)}` };
}
