# Pre-build pack

Built with the Mesa AI build checks (playbook snapshot dated 13 Nov 2026). Evidence is only from the case brief; anything not in it is marked.

## A0. Automation brief

- **Pain:** Anchorline wants to know whether a news-driven process can trade sensibly before risking client money. Today there is no tested process, no record of reasons and no way to see which news sources are worth trusting. Numbers on past losses: not in the case.
- **User:** Karthik, investment head. Readers: the 14 families (family 07 view) and the system owner.
- **Outcome:** in 5 US trading days (14 to 18 Dec 2026), at least 20 completed paper trades, each with a written reason, source URL and timestamp, inside the hard rules, with performance compared to SPY and a source-trust table that has learned from results.
- **Journey today:** (1) news arrives across many sources; (2) someone reads it late or not at all; (3) any trade idea has no written reason; (4) nobody records which source was right; (5) the same weak sources keep being trusted. Failure: no evidence either way before real money.

## A1. The 9 checks

| # | Check | Group | Question | Evidence | Yes/No |
|---|---|---|---|---|---|
| 01 | Problem real | Kill | Documented, ongoing pain? | The brief asks for a tested process before real money | Yes |
| 02 | Workflow repeated | Kill | Recurs regularly? | Every US trading day | Yes |
| 03 | Input available | Kill | Inputs exist and are accessible now? | EDGAR, Finnhub, PR Newswire, Alpaca paper all reachable; Alpaca News free-plan access unconfirmed | Yes |
| 04 | Output valuable | Sizing | Would someone act on it? | Karthik reads the report and changes conditions | Yes |
| 05 | Impact measurable | Sizing | Baseline and target? | Return vs SPY over the same period; 20 trades; trust table | Yes |
| 08 | ROI worth it | Sizing | Benefit clearly above cost? | Running cost about $0.20 to $0.40 a day; benefit is evidence from one week only | Uncertain |
| 06 | Failure risk OK | Boundary | Cost of a wrong output? | Paper money; real risk only if the live host is reachable, which code and CI prevent | Yes |
| 07 | Judgment protected | Boundary | Human review before anything consequential? | No per-trade approval (brief); Karthik controls conditions, halt and end-early by email | Yes, at the conditions level |
| 09 | Owner clear | Boundary | One accountable person? | System owner (the builder); Karthik owns conditions | Yes |

**The Cut:** "at least 20 trades" cannot be forced. The system will not invent a reason to hit a count. Built instead: a pace controller that lowers the score bar in small steps to a floor, and a report that says plainly how many trades are behind and why.

## A2. The 5 pre-build steps

1. **Outcome:** excess return over SPY on completed paper trades, with every trade traceable to a source, and a trust table that moves with results.
2. **Baseline:** $100,000 paper equity and SPY at the pilot start (stored as the `baseline` equity snapshot). No past trading data exists.
3. **Workflow redesign:** AI only reads and scores news. Code does the dedupe, the rules, the sizing, the orders, the exits and the email checks. Karthik moves from picking trades to setting conditions. Capability ceiling: at most 5 new entries a day, at most 10 open positions, opening auction only, so Karthik's evening email stays under 900 words.
4. **Measurement:** primary: excess return vs SPY per trade and in total. Lag: trades close in up to 3 trading days. Early warnings: feed errors, rejection mix, LLM spend, reconciler breaches, loop health after 10 closed trades.
5. **Kill criteria:** early: daily loss 2%, LLM spend kill, any paper-URL failure, any reconciler breach -> halt entries. Lagging: drawdown 5% -> halt; loop health "failing" (trusted sources underperform) -> review sources. Action: halt, root-cause, fix, re-run evals, redeploy.

## A3. Components map

See the table in [PROJECT_CONTEXT.md](PROJECT_CONTEXT.md#components-map-as-built). Copy-by-hand list:

- Trigger: GitHub cron (decide, report, after-open, settle, final-flatten, mail-poll).
- Input: EDGAR 8-K | Alpaca News | Finnhub | PR Newswire RSS | Gmail IMAP.
- Context: source trust | event priors | config version | market facts | sender verification.
- Processing: prefilter (dedupe, freshness, ticker evidence, injection scan) | deterministic score | risk gate | reconciler | format validator.
- AI: Haiku triage -> Sonnet thesis (JSON only, no tools) | Sonnet email parser.
- Output: Alpaca paper orders | evening email | ack email | dashboard. Human gate (dashed): Karthik's condition emails.

## A4. First prompt and accounts

First prompt: the brief itself ("Claude Code build prompt: Anchorline Capital news-driven paper-trading pilot"). Accounts: Alpaca paper, Anthropic API, Finnhub, Neon, Gmail with app password, GitHub, Vercel. SEC needs a contact User-Agent only.

## A5. Evals

62 cases in [evals/EVALS.md](../evals/EVALS.md) with Input / Expected / Assertion / Severity, five types per condition where it applies (deep valid, deep invalid, boundary high, boundary low, garbage). Run on the memory store and on real Postgres. Target met: 0 failures.

## Part B (short answers; full audit in GUARDRAILS.md)

- **Silent failures made loud:** feed errors and empty feeds are listed in the report; jobs record `failed`/`partial` in `job_runs` and `/api/health` returns 503; "QUEUED, not yet filled" instead of "bought".
- **No good answer:** the analyst may answer "unsure" and nothing is traded; a quiet day still gets a report.
- **Rule conflicts:** email patches are validated against hard ceilings; a rejected change is reported as "NOT applied" with the reason.
- **Feedback loop:** Act = trade; Signal = excess return vs SPY at close; Capture = `trades`; Store = `trust_history`; Retrieve = source and event-type trust at scoring; Apply = 25% of the score plus a 0.30 floor. Loop is judged after 10 closed trades.
- **Agents:** not an agent; a pipeline (ADR 0002).
- **Cost:** about $0.20 to $0.40 a day, logged per call in `llm_calls`; alert $5, kill $15.
- **External data:** official APIs and feeds only; no scraping.
- **After launch:** owner watches `/owner`; revert with `vercel rollback` or `DRY_RUN=true`.
