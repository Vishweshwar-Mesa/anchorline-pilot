# Pre-build pack

Built with the Mesa AI build checks (playbook snapshot dated 13 Nov 2026; the live playbook could not be read from the build session). Evidence is only from the case brief (`docs/company.md`, the build prompt) and from the system as built. Anything not in the case is marked "not in the case". Re-checked against the code on 15 Dec 2026, 18:30 IST.

## A0. Automation brief

- **Pain:** Anchorline wants to know whether a news-driven process can trade sensibly before risking client money. Today there is no tested process, no record of reasons and no way to see which news sources are worth trusting. Numbers on past losses: not in the case.
- **User:** Karthik, investment head. Other readers: one client family (family 07 view) and Mr Anand, the owner, who wants a simple summary.
- **Outcome:** in 5 US trading days (14 to 18 Dec 2026), at least 20 completed paper trades, each with a written reason, source URL and timestamp, inside the hard rules, with performance compared to SPY and a source-trust table that has learned from results.
- **Journey today:** (1) news arrives across many sources; (2) someone reads it late or not at all; (3) any trade idea has no written reason; (4) nobody records which source was right; (5) the same weak sources keep being trusted. Failure: no evidence either way before real money.
- **So what:** without evidence, the committee either never adopts news-driven ideas or adopts them on hype (Mr Anand's "whatever looks hottest" view, which the committee overruled). The rupee cost of either is not in the case.

## A1. The 9 checks

| # | Check | Group | Question | Evidence | Yes/No |
|---|---|---|---|---|---|
| 01 | Problem real | Kill | Documented, ongoing pain? | The brief asks for a tested process before real money | Yes |
| 02 | Workflow repeated | Kill | Recurs regularly? | Every US trading day | Yes |
| 03 | Input available | Kill | Inputs exist and are accessible now? | Verified live on 15 Dec: EDGAR 207, Alpaca News 600, Finnhub 78, PR Newswire 20 items; Alpaca paper account active with $100,000 | Yes |
| 04 | Output valuable | Sizing | Would someone act on it? | Karthik reads the evening report and changes conditions by email | Yes |
| 05 | Impact measurable | Sizing | Baseline and target? | Return vs SPY over the same period; 20 completed trades; trust table | Yes |
| 08 | ROI worth it | Sizing | Benefit clearly above cost? | Measured model cost $0.09 for a full day (shadow run); hosting and data on free tiers. Benefit is evidence from one week only | Uncertain |
| 06 | Failure risk OK | Boundary | Cost of a wrong output? | Paper money; real risk only if the live host were reachable, which code and CI prevent | Yes |
| 07 | Judgment protected | Boundary | Human review before anything consequential? | No per-trade approval (brief); Karthik controls conditions, halt, flatten and end-early by verified email | Yes, at the conditions level |
| 09 | Owner clear | Boundary | One accountable person? | Karthik owns the conditions and acts on the report; the builder owns the system | Yes |

**The Cut:** "at least 20 trades" cannot be forced. The system will not invent a reason to hit a count. Built instead: a pace controller that lowers the score bar in small steps to a floor, and a report that says plainly how many trades are behind and why. Realistic range after the shadow run (1 qualifying order on a normal day): well under 20 unless news flow is strong or Karthik shortens the hold by email (`max_hold_days: 1`).

## A2. The 5 pre-build steps

1. **Outcome:** excess return over SPY on completed paper trades, with every trade traceable to a source, and a trust table that moves with results.
2. **Baseline:** $100,000 paper equity and SPY at the pilot start (stored as the `baseline` equity snapshot). No past trading data exists.
3. **Workflow redesign:** AI only reads and scores news. Code does the dedupe, the rules, the sizing, the orders, the exits and the email checks. Karthik moves from picking trades to setting conditions. Capability ceiling: at most 6 new entries a day, at most 10 open positions, 10% per stock, 15% cash floor, opening auction only, at most 12 full analyses a day, and an evening email under 900 words (trimmed, never padded).
4. **Measurement:** primary: excess return vs SPY per trade and in total. Lag: trades close in up to 3 trading days. Early warnings: feed errors, rejection mix, LLM spend against $1 alert / $3 kill, reconciler breaches, job health grid, loop health after 10 closed trades.
5. **Kill criteria:** early: daily loss 2%, LLM spend $3 a day, any paper-URL failure, any reconciler breach -> halt entries (exits still run). Lagging: drawdown 5% -> halt; loop health "failing" (trusted sources underperform) -> review sources. Action: halt, root-cause, fix, re-run evals, redeploy.

## A3. Components map (as built, 15 Dec)

Full table: [PROJECT_CONTEXT.md](PROJECT_CONTEXT.md#components-map-as-built). Copy-by-hand list:

- **Trigger:** Vercel Cron, once a day per job (mail-poll, decide, report, after-open, final-flatten, settle); the decide firing chains mail-poll -> decide -> report and calls itself again until done. GitHub Actions cron is configured as a second scheduler (has not fired so far) and is used for manual runs.
- **Input:** EDGAR 8-K | Alpaca News | Finnhub | PR Newswire RSS | Gmail IMAP (Karthik's emails).
- **Context:** source trust | event-type priors | conditions version | market facts (price, liquidity, Alpaca market data) | sender verification (From + DKIM/SPF).
- **Processing (code):** prefilter (dedupe, freshness, ticker evidence, prompt-injection scan) -> deterministic score -> risk gate -> order placement on the paper host -> reconciler | format validator for every outgoing email.
- **AI (no tools, JSON only):** Gemini Flash-Lite first pass -> Gemini Flash full analysis on the best (max 12 a day) | Gemini Flash email parser. Backup: Claude Haiku/Sonnet only when a Gemini call fails.
- **Output:** Alpaca paper orders | evening report email | acknowledgement email | public dashboard (Karthik, family 07, Mr Anand).
- **Human gate (dashed):** Karthik's verified condition emails (halt, flatten, change limits, end early).

## A4. First prompt and accounts

First prompt: the brief itself ("Claude Code build prompt: Anchorline Capital news-driven paper-trading pilot"). Accounts used: Alpaca paper, Anthropic API, Google AI (Gemini backup), Finnhub, Neon (via Vercel), Gmail with app password, GitHub, Vercel. SEC needs a contact User-Agent only.

## A5. Evals (deploy gate)

62 cases in [evals/EVALS.md](../evals/EVALS.md) with Input / Expected / Assertion / Severity, five types per condition where it applies (deep valid, deep invalid, boundary high, boundary low, garbage). Run on the memory store and on real Postgres (PGlite) before every deploy, plus 45 unit tests. Target met: 0 failures. Maker-checker: two independent review agents audited the pipeline and the email/security code on 15 Dec; their findings are in CHANGELOG.md.

## Part B

**B1. Guardrails**
- Silent failures made loud: feed errors and empty feeds are listed in the report; jobs record `failed`/`partial` in `job_runs`; `/api/health` returns 503; the dashboard shows a 7-day job grid; orders read "QUEUED, not yet filled" until filled.
- No good answer: the analyst may answer "unsure" and nothing is traded; a quiet day still gets a report.
- Rule conflicts: email patches are validated against hard ceilings (cap at most 25%, cash at least 5%, hold at most 5 days); a rejected change is reported as "NOT applied" with the reason. Cost and model limits cannot be changed by email.
- External variables: market calendar, feeds and prices; overrides are Karthik's halt/flatten emails and the `DRY_RUN` switch.
- Human in the loop: at the conditions level only (brief: no per-trade approval). One wrong trade costs paper money and is capped at 10%.
- Alerts: evening report, dashboard, `/api/health`. No paging channel: not in the case.
- Friction: the report lists every rejection reason and ignored email; no "approve all" exists because there is nothing to approve per trade.
- Named owner: Karthik (conditions); the builder (system).

**B2. Feedback loop:** Act = trade; Signal = excess return vs SPY at close; Capture = `trades`; Store = `trust_history` linked to the trade; Retrieve = source and event-type trust at scoring (exact key lookup); Apply = 25% of the score plus a 0.30 floor. Judged after 10 closed trades; "failing" means trusted sources underperform untrusted ones. Shown on `/karthik` as a start-vs-now trust chart.

**B3. Evals:** see A5.

**B4. Agents:** not an agent; a pipeline (ADR 0002). Retry caps: 1 model retry, then the backup model; chunked jobs resume from a stored phase.

**B5. Cost and scale:** 14 families now, one model run a day regardless of family count. Cost logged per call in `llm_calls`; $1 alert, $3 hard stop; Haiku or Sonnet only. Free-tier limits that matter: Vercel Hobby cron runs once a day per job and fires anywhere in the hour (handled by chaining and self-continuation), Neon free compute, Finnhub 60 calls a minute.

**B6. External data:** official APIs and feeds only; no scraping. Every fetch has a timeout; failures are reported, not hidden.

**B7. After launch:** revert with `vercel rollback` or `DRY_RUN=true`; debug order: recent changes, AI layer, database, hosting, external APIs (RUNBOOK.md). Data drift owner, adoption champion and feedback channel beyond email: not in the case.

**B8. Delivery:** a pipeline automation, not an agent, because every consequential step is a rule. V1 on Vercel + Neon; repo github.com/Vishweshwar-Mesa/anchorline-pilot. Viva questions to prepare: why no per-trade approval, why the AI has no tools, why paper only, why 20 trades is not forced, why Vercel Cron.

## Open items

- 20 completed trades is unlikely at current settings; decision for Karthik: shorten the hold by email or accept fewer trades.
- GitHub scheduled runs have never fired; Vercel Cron carries the schedule.
- Not in the case: rupee cost of the current process, alert channel beyond email, data drift owner, adoption KPIs after the pilot.
- Lower-risk audit items still open: listed in PROJECT_CONTEXT.md.
