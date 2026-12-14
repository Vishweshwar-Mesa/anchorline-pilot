/** Deterministic score. Weights are fixed in code (not changeable by email or LLM). */
export const SCORE_WEIGHTS = { materiality: 0.35, confidence: 0.25, source_trust: 0.25, event_prior: 0.15 } as const;

export function computeScore(x: { materiality: number; confidence: number; source_trust: number; event_prior: number }): number {
  const c = (v: number) => Math.max(0, Math.min(1, Number.isFinite(v) ? v : 0));
  const s =
    SCORE_WEIGHTS.materiality * c(x.materiality) +
    SCORE_WEIGHTS.confidence * c(x.confidence) +
    SCORE_WEIGHTS.source_trust * c(x.source_trust) +
    SCORE_WEIGHTS.event_prior * c(x.event_prior);
  return Math.round(s * 10_000) / 10_000;
}
