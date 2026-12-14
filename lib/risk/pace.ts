import { MIN_SCORE_FLOOR, PACE_STEP } from "../config";

export interface PaceState {
  required: number;
  completed: number;
  open: number;
  tradingDaysTotal: number;
  tradingDaysElapsed: number; // days before today inside the pilot
  expectedByNow: number;
  behindBy: number;
  baseMinScore: number;
  effectiveMinScore: number;
  note: string;
}

/**
 * Pace controller. Only lowers min_score in 0.02 steps down to 0.50 when behind pace.
 * It NEVER relaxes evidence rules (URL, timestamp, freshness, materiality, not chased, liquidity): those stay in the gate.
 * "Behind" counts trades already completed plus trades open (which will complete by their exit date).
 */
export function paceController(x: { required: number; completed: number; open: number; tradingDaysTotal: number; tradingDaysElapsed: number; baseMinScore: number }): PaceState {
  const expectedByNow = Math.ceil((x.required * (x.tradingDaysElapsed + 1)) / Math.max(1, x.tradingDaysTotal));
  const have = x.completed + x.open;
  const behindBy = Math.max(0, expectedByNow - have);
  const steps = Math.ceil(behindBy / 2); // one 0.02 step per 2 trades behind
  const effective = Math.max(MIN_SCORE_FLOOR, Math.round((x.baseMinScore - steps * PACE_STEP) * 100) / 100);
  const eff = Math.min(x.baseMinScore, effective);
  return {
    ...x,
    expectedByNow,
    behindBy,
    effectiveMinScore: eff,
    note: behindBy > 0 ? `behind pace by ${behindBy} (have ${have}, expected ${expectedByNow}); min_score ${x.baseMinScore.toFixed(2)} -> ${eff.toFixed(2)} (floor ${MIN_SCORE_FLOOR})` : `on pace (have ${have}, expected ${expectedByNow}); min_score ${eff.toFixed(2)}`,
  };
}
