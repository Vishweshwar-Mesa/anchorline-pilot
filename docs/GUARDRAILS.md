# Guardrail audit

Last audit: 2026-12-15, by Claude Code (build session). Method: read the code paths below, run `npm run lint`, `npm test` (26/26) and `npm run evals` (62/62), and check the diagrams in ARCHITECTURE/DATA_ARCHITECTURE/DATA_MODEL against the code.
Status legend: **present** (enforced in code and tested), **weak** (enforced but with a known gap), **missing**.

| # | Guardrail | Status | Where enforced | Note |
|---|---|---|---|---|
| 1 | Paper-URL assertion on every Alpaca trading call | present | `lib/broker/alpaca.ts` `assertPaperUrl()` in constructor and in `trade()` per call | evals 29-30 |
| 2 | Live trading host appears nowhere in repo | present | `scripts/guard-live-host.mjs` in `npm run lint` and CI | pattern built from parts |
| 3 | 10% cap before order | present | `riskGate` (sizing at price x 1.05, max 8%), `preOrderCheck` | evals 1-7 |
| 4 | Cap re-checked by reconciler, trim drift | present | `lib/risk/reconcile.ts`, called in decide, after-open, settle | evals 4-5, 41 |
| 5 | Cash floor and never negative | present | `riskGate` (cash minus queued buys minus reserve), `preOrderCheck`, reconciler | evals 8-12; uses `cash`, never buying power |
| 6 | Max hold enforced | present | `plannedExit` + independent `holdBreach` in reconciler | evals 13-17 |
| 7 | No order without stored reason, URL, timestamp | present | trade row inserted before order; DB check `trade_has_evidence`; gate `has_url`/`has_timestamp` | eval 34 |
| 8 | LLM has no tools, schema-validated output | present | `lib/llm/client.ts` (no `tools` param ever), zod `.strict()` | eval 27 |
| 9 | Untrusted news never reaches the gate as instructions | present | delimiters + system rule, code injection scan, ticker evidence, URL match, ticker match | evals 23-25; regex scan is **weak** against novel phrasings, but the gate's evidence checks still apply |
| 10 | Untrusted email never acted on | present | `verifySender` (exact From + aligned DKIM/SPF in topmost Gmail header); unverified mail not parsed | evals 35-40, ADR 0005 |
| 11 | Email patch only within allowed schema and ceilings, atomic | present | `ConfigPatchSchema.strict()`, `applyParsed` | evals 41-46 |
| 12 | Idempotent jobs, no double trade | present | `runOnce` run keys, unique `client_order_id`, unique trade per candidate, broker lookup before resubmit | evals 32-33 |
| 13 | client_order_id contains trade id | present | `clientOrderId()` | eval 34 |
| 14 | Quiet-day email always sent | present | `reportJob` runs every trading day, backup slot | eval 48 |
| 15 | Format contract validated before every send | present | `prepareForSend` (validate, autofix, re-validate, block) | evals 49-50 |
| 16 | Truthful outcomes | present | report/acks built from stored status; "QUEUED, not yet filled"; "NOT applied" | evals 43-46, 51-53 |
| 17 | Spend alert and LLM kill switch | present | `MeteredLlm` checks spend before each call; dashboard burn meter | eval 55 |
| 18 | Daily loss / drawdown halts | present | `evaluateKillSwitches` | evals 56-57 |
| 19 | Reconciler breach halts new entries | present | `state.reconciler_breaches` read by gate | not separately evaluated (covered by unit logic) |
| 20 | No secret in repo or logs | present | `.gitignore`, `guard-secrets.mjs`, `redact()` on events, validator blocks secret values in email | |
| 21 | Maker-checker eval in CI | weak | `scripts/maker-checker.mjs` runs only if `ANTHROPIC_API_KEY` GitHub secret is set; otherwise SKIPPED | manual step for the user |
| 22 | Recipients only Karthik | present | validator + contract (recipients change other than Karthik is NOT applied) | eval 50 |
| 23 | Common-stock filter (no ETFs) | weak | `isCommonStock` name/exchange heuristic; Alpaca has no ETF flag | |
| 24 | Sector blocklist | weak | Finnhub `finnhubIndustry` + synonym table; unknown sector fails closed | |
| 25 | Adverse-news exits | weak | depend on LLM triage of held tickers; if the LLM is killed, time exits and stops still protect | |
| 26 | Dashboard pages match DESIGN.md | present | screens /karthik, /family/07, /owner, /demo, /api/health exist; screenshots pending deploy | |
| 27 | Jobs act only at the right time, whatever triggers them | present | `JOB_WINDOWS_ET` + `outsideWindow` (no run key written outside the window); buys only 07:00-09:27 ET at the order point (`placeEntries`); report waits for today's decide; GitHub workflow skips slots >45 min late; unit test ties every cron in `vercel.json` and `jobs.yml` to its window | evals `late or early scheduler triggers`, `buy window at the order point`; tests `schedules sit inside the job windows`. Added after GitHub delivered 15 Dec's schedule ~17 h late on 16 Dec |
| 28 | Layered recovery and self-repair | present | 1) primary Vercel cron per job; 2) GitHub backup slots + Vercel self-continuation; 3) `supervisorJob` fired hourly 12-23 UTC by Vercel and every 30 min by GitHub re-runs anything missing, failed or half-done inside its window; 4) stop rule: max 4 failed attempts per job per day, then `needs_attention`; 5) DB retry only on connection failures; evening report states what was repaired | evals `self-repair supervisor (layer 3)`, `database retry only where it is safe`; mutation-checked |
| 29 | No buy on a US half day (pilot extended to 31 Dec) | present | `NO_ENTRY_DATES` (default 2026-11-27, 2026-12-24) checked in `placeEntries` before any order: the market shuts at 13:00 ET and the same-day sell runs from 14:00 ET, so a buy would sit over the holiday without its stop. Exits still run. Evals: `early-close days` (mutation-checked) |

## Five trust parameters

| Parameter | How this build meets it |
|---|---|
| Predictable | Fixed schedule, fixed score weights, code risk gate, config only changes through validated versions |
| Honest | Messages generated from recorded outcomes; "NOT applied", "QUEUED, not yet filled", feed errors and failed jobs reported |
| Verifiable | Every trade has reason, URL, timestamp, score parts, gate checks, order ids, fills; trust_history; events log; public dashboard |
| Responsive | Mail poll every 30 minutes; verified changes acknowledged and applied from the next job; enforce runs exits when allowed |
| Recoverable | Idempotent jobs with backup slots, server-side OCO stops, kill switches, halt/flatten conditions, git revert per CHANGELOG |
