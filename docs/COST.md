# Cost model

All figures are estimates from the pricing in ADR 0001/0008 and the caps in `lib/config.ts`. Actual spend is logged in `llm_calls` and shown on /karthik.

## Per run (decide)

| Item | Volume (estimate) | Unit cost | Cost |
|---|---|---|---|
| Triage (Haiku 5.5) | up to 400 items x ~1,800 in / ~300 out tokens | $0.10 / $0.50 per M | about $0.13 max |
| Thesis (Sonnet 5.5) | ~10-30 items x ~1,800 in / ~400 out | $2 / $10 per M | about $0.07 - $0.23 |
| Email parse (Sonnet 5.5) | 0-3 emails x ~1,500 in / ~400 out | $2 / $10 per M | about $0.01 |
| **Per day** | | | **about $0.20 - $0.40** |
| Per week (5 days) | | | about $1 - $2 |

Thresholds: alert USD 1/day, kill USD 3/day (`DAILY_LLM_ALERT_USD`, `DAILY_LLM_KILL_USD`; owner asked for the lowest burn). Model ceiling: only Haiku or Sonnet ids are ever called (`isAllowedModel`); Haiku runs the first pass with thinking off; at most 12 Sonnet thesis calls per trading day (`max_thesis_per_day`). The daily item cap (400) keeps the worst case far below the alert.

Data and hosting: $0 (Alpaca paper + Basic data, SEC EDGAR, Finnhub free, PR Newswire RSS, Neon free, Vercel Hobby, GitHub Actions on a public repo, Gmail).

## Human baseline

An analyst spends about 2 hours before every US open (brief). 5 days = 10 analyst hours per week. The system's marginal cost is about $1-2 per week plus monitoring time.

## Effort log

| Date | Who | What | Time |
|---|---|---|---|
| 2026-12-15 | Claude Code | Full build: docs, schema, risk gate, jobs, evals, dashboard, CI | one session |
