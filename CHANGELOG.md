# Changelog

All notable changes to this project. Format: [Keep a Changelog](https://keepachangelog.com/en/1.1.0/). Each entry says what, why, how, guardrails affected and how to revert.

## [Unreleased]

### Changed (pilot extended to 31 Dec, owner decision on 18 Dec)
- **What:** `PILOT_END` moved from 18 Dec to 31 Dec 2026 (Vercel production env and code default). Eight more US trading days: 21, 22, 23, 24 (half day), 28, 29, 30, 31 Dec. 25 Dec and 1 Jan are market holidays (the jobs use Alpaca's calendar).
- **Why:** the owner wants the system to keep trading; 9 of 20 trades were completed by 17 Dec and the 10-a-day ceiling made 20 impossible by 18 Dec.
- **How:** orders are sent only inside the pilot window, so extending the window keeps orders flowing; nothing else about the rules changes (10% cap, cash floor, 1-day hold, kill switches, email trust). The pace controller now spreads the 20 over the longer window, so the score bar returns toward 0.60 while on pace and drops again if behind.
- **New rule: no buys on half days** (`NO_ENTRY_DATES`, default 27 Nov and 24 Dec 2026). The market closes at 13:00 ET while the same-day sell runs from 14:00 ET, so a 24 Dec buy would be held over Christmas with its stop cancelled. Evals: `early-close days` (3 cases, mutation-checked).
- Dashboard day counts skip market holidays (`US_MARKET_HOLIDAYS`); page text says 14 to 31 Dec.
- Guardrails affected: adds row 29; none weakened. Revert: set `PILOT_END=2026-12-18` in Vercel and redeploy.

### Added (testing against Atlassian's seven test types, 17 Dec)
- **`docs/TESTING.md`**: unit, integration, functional, end-to-end, acceptance, performance and smoke tests mapped to files and commands; an acceptance matrix tying each brief requirement to its tests and live evidence; misuse tests; an exploratory session record.
- **Smoke test** (`scripts/smoke.mjs`, `npm run smoke`, `.github/workflows/smoke.yml`): read-only GETs against the live site after every production deploy, every 6 hours and on demand. Every page opens, no secret-shaped string or school address in the HTML, the removed disclaimer stays removed, unknown pages 404, job endpoints without the secret 401, each response inside 10 s. Uses no secret. Fails against a wrong site (checked).
- **Performance and load evals** (3 cases): 600 news items through the real decide job within a time budget, no endless loop, entries ceiling, 10% cap, no double buy of a stock, unknown tickers never traded, LLM calls inside the daily cap and all metered, duplicate trigger under load places nothing.
- **End-to-end replay now asserts** every stage (buy, stop exit, rejected weak news, report to Karthik only, trust drop after a loss) and runs in CI.

### Fixed (17 Dec)
- **`npm run replay` crashed on start** since the PGlite cleanup (16 Dec): the harness imported vitest, which plain `tsx` cannot load. The cleanup is now exported (`closeOpenDbs`) and registered by the eval file. Found in the exploratory session.
- Guardrails affected: none weakened; adds checks only. Revert: delete `scripts/smoke.mjs`, `.github/workflows/smoke.yml`, the replay CI step and the load suite.

### Fixed (16 Dec: pages stopped refreshing once real positions existed)
- **`/karthik` and `/family/NN` failed to re-render with live holdings** ("Functions cannot be passed directly to Client Components"): both passed an arrow function (`valueLabel`) from a server page into the client `HBars` chart. That branch renders only when positions exist, so it first failed after the 16 Dec buys. Vercel kept serving the last good copy (pages still opened, but with stale data) and the next deploy's build failed. `HBars` now takes a format name (`usd`, `pct`, `num`) and formats inside the client component.
- **Regression test:** scans every server page for a function passed as a prop to any client component; it fails on the old code (mutation-checked).
- Process: the deploy gate command now stops on a failed build before committing (an earlier commit, 85b3394, was pushed after a failed local build; Vercel kept the previous deploy live).

### Added (layered recovery and self-repair, 16 Dec)
- **Supervisor job (`lib/jobs/supervisor.ts`), the self-repair layer.** Fired by Vercel once an hour from 12:30 to 23:30 UTC (12 crons) and by GitHub every 30 minutes (the old mail-poll slot; it reads mail first). Each firing checks, in pipeline order, what should have happened by now in New York time and re-runs whatever is missing, failed or half-done, inside that job's window: decide (07:00-09:30 ET), report (after decide, before 09:30 ET), after-open (09:35-16:00 ET), final-flatten when positions are due and unsold (14:00-15:50 ET), settle (after 16:00 ET). Every job is idempotent, so a firing when all is well changes nothing.
- **Recovery layers:** 1) the primary Vercel cron; 2) GitHub backup slots and Vercel self-continuation; 3) the supervisor, from two independent schedulers; 4) a stop rule: at most 4 failed attempts per job per day, then the job is flagged `needs_attention` (no loops, no runaway cost); safe defaults still apply (no buy after 09:27 ET, a missed exit is sold at the next open).
- **Database retry, connection failures only** (e.g. Neon waking up): up to 3 tries with back-off. A failure after the query was sent is never retried, so an insert cannot be duplicated.
- **Feedback on the system itself:** the evening report's System health section now says which jobs the supervisor re-ran and which need attention. Events are stamped with the job clock.
- Evals: missed morning recovered (buy + report), no double buy or email when all ran, stop rule after 4 failures shown in the report, one crashing job does not stop the others, DB retry only on connect failures. Mutation-checked.
- Revert: remove the supervisor crons from `vercel.json` and map the GitHub `7,37` slot back to mail-poll.

### Fixed (sweep for the same class of bug, 16 Dec)
- **Buys are refused outside 07:00-09:27 ET at the order point itself,** whichever job calls it. Before, the buy step accepted any time before 09:27 ET (so 01:34 ET produced orders) and any time after 16:00 ET (a day order then fills the next session while the trade records today as its entry date, breaking the hold rule). Before 07:00 nothing is sent and candidates are kept for the morning run. Eval: `buy window at the order point`.
- **GitHub workflow skips scheduled slots more than 45 minutes late** (mail-poll excepted; small early starts allowed), so late deliveries no longer hit the endpoint or produce failure emails. The server-side window remains the real guard.
- **Regression test ties schedules to windows:** every GitHub slot and every Vercel cron for decide, report, after-open, final-flatten and settle must land inside its job's window (decide's whole Vercel hour). Moving a schedule outside fails the build.
- Mutation-checked: disabling the job-window guard, the buy-window guard, or moving a cron outside its window each makes the tests fail.
- Checked and fine: final-flatten sends only while the market is open; night-time exits for the open queue correctly; mail-poll's report trigger is covered by the report window; a missed final-flatten is caught at the next open.
- Known gap: if every settle trigger (Vercel 17:00-17:59 ET, GitHub 16:31 and 18:17 ET) is missed, that day's settle does not run late; the next settle and after-open sync fills and exits, but the closing snapshot for that day is missing.

### Fixed (incident 16 Dec: GitHub delivered 15 Dec's scheduled runs ~17 hours late)
- **What happened.** Between 05:51 and 07:28 UTC on 16 Dec (01:00-02:30 ET), GitHub Actions ran 15 Dec's delayed schedule in a burst. Our jobs trusted the trigger: decide ran at 01:34 ET (2 buy orders queued for the open: TRMB, UNH, each from a real news item and passing every rule, but decided before the morning news and pre-market prices), the evening report was sent at 12:24 IST, and after-open ran before the open (the two failed GitHub runs the owner was emailed about). The day's run keys were used up, so the proper 16 Dec decide and report would have been skipped, and 430 of 600 first-pass calls were spent.
- **Fix: every job runs only inside its New York time window** (`JOB_WINDOWS_ET` in `lib/jobs/context.ts`): decide 07:00-09:30 ET, report 01:30-09:30 ET and only after today's decide has finished (from 09:00 ET the backup goes out anyway and says decide did not finish), after-open 09:35-16:00 ET, settle after 16:00 ET. A trigger outside its window is logged (`outside_window`) and does nothing; it writes no run key, so the proper run still happens. Evals: `late or early scheduler triggers` (3 cases, including a replay of the incident).
- Daily first-pass limit 600 -> 1,000 (operator field; about $0.0004 a call, $3 kill unchanged).
- Data repair for 16 Dec (production, recorded here): the early run keys were renamed with a `:late-trigger` suffix (kept for audit, not deleted), the early decide state was cleared, and the 12:24 IST report's dedupe key was renamed `report:2026-12-16:early`, so tonight's decide and report run normally. TRMB and UNH orders kept (real reasons, all rules passed, sold the same afternoon under the 1-day hold); they count toward today's 10.
- Revert: remove the `outsideWindow` calls (not recommended).

### Added (dashboard as a tool, four distinct views, 15 Dec 22:30 IST)
- **Left-sidebar tool shell.** The top bar shows only "Anchorline Capital Pilot". Views: Overview, Mr Anand (owner), Karthik (investment head), Committee, Families (01-14). Admin: Orders, Job runs, Cost and ROI, Logs, Sources and learning. Guide: Demo walkthrough. Drawer under 1024 px.
- **Four different views, not one reskinned page.** Karthik: every trade with its written reason and source link, results by news source with how to block one by email, funnel, daily running cost, emails and what was done with them. Mr Anand: plain-language summary, cost vs result, rules kept, his "all into the hottest stock" idea against the rules. Committee (`/committee`; `/decisions` redirects): a decision record per trade (news, model view, score vs bar, every rule check, size and exit, outcome), the trade-offs made, top rejected ideas, condition changes. Family representative (`/family/01`..`/family/14`): only that family's share.
- **14 families, each with a representative,** in one data file (`lib/dashboard/families.ts`, equal 1/14 shares, capacity 50: adding families is a data change). `/families` lists them; ids outside the list give 404. No personal names are invented.
- **Admin pages:** Orders (every order, timeline and diagnosis, including the 15 Dec expired auction orders), Job runs (expected vs actual per weekday, missed or pending, feedback), Cost and ROI (interactive: analyst hours saved, rupee rate, families up to 50, model and hosting cost, formulas shown), Logs (filterable, masked), Sources (trust and results).
- "Completed trades X / 20" progress with trading days left, on Overview, Mr Anand and Committee.

### Changed
- "Paper money, not investment advice" removed from every web page (it stays in emails).
- Motion never hides content from automated browsers (evaluators, crawlers, screenshot tools), and anything not yet revealed after 1.5 s is shown, so a full-page capture is never blank.
- Eval harness closes each in-process Postgres after its test; unclosed instances made later cases very slow on a loaded machine.

### Fixed
- Equity line drew backwards (points now sorted; baseline placed at its trade date). Stale positions hidden once a newer snapshot exists. Missing numbers show "-" not $0.00. A failed data load keeps the last good page instead of rendering zeros.
- Privacy: emails masked everywhere, ignored-email subjects hidden, error text scrubbed of database hosts, IPs and tokens.

### Changed (push for 20 completed trades, 15 Dec 21:00 IST)
- **Wider universe, more buys a day, same risk rules.** Conditions version 3 (source system, owner decision): liquidity floor $50M -> $15M average daily dollar volume (on 15 Dec, 187 items were dropped for liquidity alone; a $5-8k position is under 0.06% of a $15M day), `max_new_entries_per_day` 8 -> 10 (the email ceiling). Unchanged: 10% per-stock cap, 15% cash floor, $5 price floor, 1-day hold, score floor 0.50. Full analyses a day 12 -> 24 (about $0.25 a day at most; $3 kill unchanged). Revert: insert a config version with 50M and 8; set 12 in `lib/config.ts`.
- **SEC filings are read, not just their headings.** On 15 Dec, 182 items ended "unsure" because the model saw only the 8-K item number. Ingest now opens up to 90 filings (was 25), 3 at a time within SEC fair access, and passes the press-release exhibit or main document to the analyst.
- **Credible outlets only from Finnhub.** Items are kept only from national news houses, wire services and official press-release wires (`CREDIBLE_OUTLETS` in `lib/news/sources.ts`); contributor and social content (e.g. SeekingAlpha pieces) is dropped before scoring. Test: `credible outlets only`.
- **Model order in production.** The code default is Gemini primary, but the shadow run showed Gemini latency from 0.8 s to 27 s and a 60 s timeout on Flash, which would push the morning past the order window. Production runs Claude primary with Gemini as backup (`LLM_PRIMARY=anthropic`). Remove that variable to switch back.

### Fixed (A-to-Z audit, 15 Dec)
- **1-day hold would halt all buying the next morning.** A position held overnight counted as a hold breach, and any breach halts new entries. One day over (exit being sent in the same run) is now a warning; two days over (an exit already failed) stays a breach. Eval: `1-day hold (conditions v2)`.
- **A same-day trade could be sold in the morning** if an enforce run (after Karthik's email) ran mid-session. Close-mode exits due today are left to final-flatten.
- **final-flatten stopped at the first error.** Each trade now has its own try/catch; a 422 on cancelling a protective order is re-read instead of thrown; a failed exit marks the run partial so the cron handler retries it 15 s later. Eval: `final-flatten resilience`.
- **Daily-loss switch could never fire with a flat book** (broker day change is ~0 before the open). It now also compares the last two closing snapshots and uses the worse. Evals: 2.5% loss halts, 0.5% control buys.
- **Old reconciler breaches could halt a later day;** the state is now written every run with its date and only today's breaches count.
- **First pass and full analysis shared one 09:10 ET stop;** first pass now stops 09:05, full analysis 09:20 (orders before 09:27).
- **Trade reason said "sell at the close"**, but the exit is a market order in the afternoon. The text now says what happens. Guardrail 8.
- **Cron handler:** report never sent on an unfinished decide from either cron; a failed decide no longer blocks the report (which says so); a failed mail-poll no longer marks the cron failed or stops self-continuation; `done` defaults to false.
- **Store:** default select limit 1,000 -> 100,000 so spend and cap sums never undercount; `runOnce` reclaims a stale run with a conditional update so two callers cannot both run.
- **Email:** an email left "received" by a crash is resumed; a config version already stored for that email is reused, never applied twice; failed acknowledgements are retried for 3 days; the ack describes the stored values.
- **Guards:** live-host grep is case-insensitive; secret grep adds Alpaca live key ids, GitHub fine-grained tokens, Gmail app passwords and assigned secret values.

### Changed
- **Gemini is now the primary model; Claude is the backup** (owner decision 15 Dec 20:40 IST). The case brief PDF names no model vendor. First pass: Gemini 3.5 Flash-Lite; full analysis and email parsing: Gemini 3.5 Flash; Claude Haiku/Sonnet only when a Gemini call fails. Same schema validation and spend kill. Dashboard cost families renamed. Shadow run gained `SHADOW_AT` to test a pre-market morning during market hours. Tests: `Gemini primary, Claude backup`. Revert: `LLM_PRIMARY=anthropic` in Vercel. ADR 0008 update.

### Changed
- **Owner decision 15 Dec 20:25 IST: "push for 20 trades".** The 15 Dec buys expired unfilled, leaving 3 trading days; at 6 buys a day the ceiling was 18. Conditions version 2 (source system, applied by owner decision): `max_new_entries_per_day` 6 -> 8, `max_hold_days` 3 -> 1 (sell at the same day's close, frees slots and cash daily). Operator field `max_llm_items_per_day` 400 -> 600 (389 used on 15 Dec). Score floor unchanged at 0.50: no weaker reasons. Both values are inside the email ceilings (10 buys, 1-5 days). Revert: insert a config version with 6 and 3; set 400 back in `lib/config.ts`.

### Fixed
- **All three buys on 15 Dec expired unfilled at the open.** Entries were market-on-open (`opg`) orders; the Alpaca paper account accepted them at 08:22 ET and expired them at 09:30-09:32 ET with no fill (the stocks traded normally). Paper accounts simulate auction orders and can lapse them. Entries and exits now use market `day` orders: sent before 09:30 ET they queue and fill at the open; final-flatten sends a market order while the market is open instead of market-on-close. The 09:27 ET cutoff for new buys stays (no chasing intraday). The mock broker now refuses `opg`/`cls`, so the evals fail if auction orders come back. The three expired orders are recorded as "not filled" by after-open; nothing is invented. Guardrail 8 unchanged.

### Changed
- `docs/PREBUILD_PACK.md` re-checked against the build: scheduler is Vercel Cron (chained, self-continuing), Gemini backup box added, owner view is Mr Anand's, entry cap 6, cost $1/$3 and measured $0.09/day, inputs verified live, full Part B and open items. Docs only.

### Fixed (independent audit of the trading pipeline, 15 Dec)
- **Decide could not finish in one Vercel Cron call** (estimated 250-300 s against a 240 s loop, and GitHub cron is not firing, so nothing would continue it). Now: Haiku first pass runs 16 calls at a time (was 8); the cron handler only starts a chunk in the first 180 s, then hands over to a fresh invocation of itself (`after()` + self-call with `?hop=n`, at most 6 hops). Idempotent through run keys.
- **A hung call could push a chunk past the 300 s function limit and leave the job "running" for 10 minutes.** Every feed and broker fetch now has a timeout (8-20 s); Anthropic calls 25 s with 1 retry (was 40 s with 2), Gemini 25 s.
- **Missed "sell at the open" exits waited a day.** final-flatten now also sends a market-on-close exit for any open-mode exit due today or earlier that was not sent, so no trade overruns its max hold.
- **Report could say "Quiet day" when decide had not finished** (intent, not outcome). It now says no buy orders are recorded because the decision job has not finished. Guardrail 8.
- Checked and clean: risk gate, sizing, cash floor, duplicate-order protection, kill switches, rate limits.

### Fixed (independent audit of email, dashboard and security, 15 Dec)
- **Sender check: SPF comment spoof closed.** `verifySender` matched `smtp.mailfrom=` anywhere in the SPF clause, including the bracketed comment where Gmail echoes the attacker's envelope address. Comments are now removed first and the domain is read only from the `smtp.mailfrom` property. Guardrail 6. Test: `SPF comment text cannot pass alignment`.
- **Report could be blocked by spam.** Every ignored email added a line; past 900 words the validator blocked the report with no way to shorten it. The report now lists the latest 5 ignored emails plus a count, and the fixer trims the longest bullet list (headings and non-bullet lines kept, the cut is stated). Guardrail 7 unchanged: the fixed email is re-validated.
- **A dash in a subject blocked the email for good** (the fixer changed the subject but the re-check compared with the original). The re-check now uses the same normalised subject.
- **Public pages cached 30 s** (`revalidate = 30`), `/api/health` cached 20 s at the edge, so refresh loops or crawlers cannot exhaust the 3-connection pool the jobs share.

### Fixed
- **Scheduler audit (15 Dec 18:10 IST).** GitHub scheduled runs have never fired for this repo, so the once-a-day Vercel Cron is the real scheduler. The decide cron now runs mail-poll, decide and then the evening report in one firing (report only when decide finished), so the report goes out before the 20:00 IST open; the report cron is the backup and finishes decide first. final-flatten backup moved one hour earlier (14:00-14:59 ET). Guardrails 7 and 9 unchanged (report still validated, all jobs idempotent). See ADR 0004 update. Revert: ADR 0004.

### Changed
- **Home page rebuilt and motion added (GSAP).** Owner said the home page looked plain. New home: live hero numbers (value, vs SPY, trades, AI cost), an animated six-step pipeline with today's counts from the database, view cards, today's IST schedule with the next job marked, and the guardrails in plain words. `app/components/Motion.tsx` (in the root layout) uses `gsap` + `@gsap/react` + ScrollTrigger on every page: cards rise in, KPI numbers count up to the server-rendered value, chart lines draw, bars and meters grow. Everything is off under `prefers-reduced-motion`, and pages are complete without JavaScript. Market-standard polish: glass sticky top bar, 12px radius, soft depth, hover lift, focus rings, tabular numbers. Pattern references: calm money UI (Mercury), outcome-first hero, trust signals up front.
- Karthik layout: cards no longer stretch into empty boxes; holdings sits beside cost; job grid columns capped. Family tiles show the starting share value before the first snapshot.

### Fixed
- **Dashboard showed the old $5/$15 LLM limits** (home page said "hard stop at $15"). The dashboard read cost limits from the stored config version; the jobs already used the operator values ($1/$3). `latestConfig` in `lib/dashboard/data.ts` now applies `OPERATOR_FIELDS` the same way as `loadConfig`. Display only: enforcement was already correct.

### Changed
- **Dashboard redesign with charts and cost analysis** (owner request). `/karthik`: KPI sparklines, portfolio vs SPY line, pipeline funnel, rejection reasons, trade cards, holdings against the cap, trust dumbbell, cost bullet plus stacked spend by model plus cost per call and per trade, 7-day job grid. `/owner` is now Mr Anand's simple view (4 numbers, chart, cash vs invested, paragraph). `/family/07` gets a value line and holdings bars. New `app/components/charts.tsx` and `spark.tsx` (own SVG, no library); old `LineChart.tsx` removed; data loaders add funnel, reasons, cost series and stats, job grid, owner positions, family curve. Every chart has a table view and an empty state.
  Fixed on the way: job-grid day bucketing used `String(date).slice(0,10)`, which breaks on Postgres Date objects. README called `/owner` a system-owner page; the case says the owner wants a simple summary.
  Guardrails: 11 unchanged (no new data exposed; ignored emails stay masked). Checked: lint, 41 tests, 62+62 evals, build, all pages 200 against the live database. Revert: `git revert` this commit.

### Added
- **Shadow run** (`npm run shadow`, `scripts/shadow-decide.ts`): the full morning pipeline against real feeds, real Alpaca market data, the real LLM and the real gate, with a throwaway in-memory Postgres, DRY_RUN forced and a mock mailer. First run 15 Dec 17:45 IST: 905 items, 751 candidates, 227 Haiku + 3 Sonnet calls ($0.09), 1 would-be order (TSLA x14, score 0.575), report composed and validated.
- **Backup scheduler: Vercel Cron** (`vercel.json`) plus a `GET` handler on `/api/jobs/[job]` that loops chunks; `maxDuration` 300. Why: GitHub scheduled runs had not started for the new repo. Revert: delete `vercel.json`.

### Fixed
- Evening report rejection categories: ordered rules, most specific first. Before, 119 of 751 rejections in the shadow run showed as "other rule", a thesis-cap rejection would have read "score below threshold" and an LLM spend kill "new entries halted". New categories: no market data, price below $5, article about a different company, model-call cap, broker refused, position or cash limit, excluded by your conditions. Test: `report rejection categories`.
- Public Actions logs: the jobs workflow printed up to 1,500 characters of each job response, which for mail-poll can include email subjects. It now prints only job, status, done, phase and a short error.

### Changed
- Production address is now https://anchorline-pilot-vish.vercel.app (owner's choice; the Vercel-generated `-liard` address still works). GitHub secret `JOB_BASE_URL` and Vercel `DASHBOARD_URL` point to it. Revert: set both back to the `-liard` address.

### Changed
- **Gemini backup tightened and set live.** Allowlist is now plain text Flash models only (`/^gemini-[0-9.]+-flash(-lite)?(-preview)?$/`: no TTS, image, live or Pro). Defaults moved to `gemini-3.5-flash-lite` / `gemini-3.5-flash` because the 2.5 models are no longer available to new keys (found by a live test). Thinking level `low`. Scrubbers also catch the newer Google key format. `GEMINI_API_KEY`, `GEMINI_MODEL`, `GEMINI_FAST_MODEL` and `FINNHUB_API_KEY` set in Vercel after live checks (Gemini: real analyst prompt via forced fallback, both roles ok; Finnhub: quote, news, profile ok). `.gitignore` ignores `*.tmp.*`.
  Why: owner asked for Gemini as backup with limits and guardrails; Anthropic stays primary because the brief names it. Revert: `vercel env rm GEMINI_API_KEY production`.

### Added
- **Gemini backup LLM** (`GeminiProvider`, `FallbackProvider` in `lib/llm/client.ts`, wired in `lib/jobs/runtime.ts`). Used only when an Anthropic call fails; Flash-class models only; same validation, same spend kill; inert until `GEMINI_API_KEY` is set. Secret scrubbers (CI guard, email validator, log redaction) now also catch Google API keys.
  Why: owner asked to keep Gemini as a backup. Guardrails: 2 (no tools, schema-validated), 10 (spend kill covers backup), 11 (key patterns). Tests: `Gemini backup` in `tests/units.test.ts`. Revert: remove `GEMINI_API_KEY` from Vercel (code then uses Anthropic only).

### Changed
- **LLM cost ceiling (owner: lowest burn, nothing above Sonnet).** Only Haiku or Sonnet model ids are accepted (`isAllowedModel` in `lib/config.ts`, checked again in `AnthropicProvider`); Haiku triage runs with thinking off; at most 12 Sonnet thesis calls per trading day (`max_thesis_per_day`); alert USD 1 and kill USD 3 per day (was 5 and 15). Cost and model fields are now operator fields: a stored config version can no longer override them (before, version 1 stored on Neon would have kept the old 5/15).
  Guardrails: 10 (LLM spend kill tighter), 2 unchanged. Tests: `LLM cost ceiling` in `tests/units.test.ts`. Revert: restore the defaults in `defaultConfig` and drop `OPERATOR_FIELDS` from `loadConfig`.
### Fixed
- **Privacy: the public `/karthik` page showed the sender and subject of unverified (ignored) emails**, which can contain third parties' personal email addresses. `lib/dashboard/data.ts` now sends only the sender's domain, hides the subject and masks addresses in the reason; verified emails from Karthik are unchanged. The evening report (sent only to Karthik) still lists them in full. Found in the first live `mail-poll`. Guardrail 11. Test: `public dashboard privacy` in `tests/units.test.ts`. Revert: restore the three fields in `loadDashboard`.

### Added
- Gmail pilot mailbox verified (IMAP and SMTP login, nothing sent) and set in Vercel; first live `mail-poll` read 7 messages and ignored all 7 (none from Karthik).
- Neon database `anchorline-pilot-db` created through the Vercel Marketplace (`vercel integration add neon`, region iad1) and connected to the project; migration applied on Neon (19 tables, RLS on). Alpaca paper keys verified and set in Vercel; `SEC_USER_AGENT` set to the project contact. Live `ingest` on production stored 816 items.
  Why: go live for the 15 Dec decide run. Guardrails: 1 (paper host and `PK` key prefix checked), 11 (values loaded from `.env` by script, never printed). Revert: remove the Neon integration in Vercel, `vercel env rm`.
- First production deploy on Vercel (https://anchorline-pilot-liard.vercel.app), public with no login; GitHub secrets `CRON_SECRET` and `JOB_BASE_URL` set; `.gitignore` also ignores `.vercel`.
  Why: the brief's public dashboard and scheduled jobs. Guardrails: 11 (secret generated locally, never printed or committed). Revert: `vercel rollback`, `gh secret delete`.

## [0.1.0] - 2026-12-15

### Added
- **Whole pilot, first build.** Pipeline: news fetchers (EDGAR 8-K, Alpaca News, Finnhub, PR Newswire RSS) -> code prefilter -> LLM analyst (Haiku triage, Sonnet thesis; JSON only, no tools, zod-validated) -> deterministic score -> risk gate in code -> Alpaca paper adapter -> reconciler -> evening report -> trust update.
  Why: the brief. How: `lib/*`, jobs in `lib/jobs/*`, HTTP endpoints `app/api/jobs/[job]`, cron in `.github/workflows/jobs.yml`.
  Guardrails: all 11 in AGENTS.md introduced. Revert: n/a (first version).
- **Paper-only enforcement.** `assertPaperUrl` in the adapter constructor and on every trading call; `PaperUrlError` is fatal at startup; `scripts/guard-live-host.mjs` fails CI if the live trading host string appears anywhere.
- **Email.** IMAP poll, sender verification (exact From plus aligned dkim/spf pass in the topmost Gmail header), LLM email parser into a strict patch schema, hard ceilings in code, ack emails, format contract with validator and auto-fix; recipients only `KARTHIK_EMAIL`.
- **Dashboard.** `/karthik`, `/family/07`, `/owner`, `/demo`, `/api/health`; light and dark themes; no login.
- **Storage on Neon Postgres** (`lib/store/postgres.ts`, `db/migrations/0001_init.sql`, `npm run db:migrate`) with an in-memory store of the same interface for tests.
  Why: the Supabase free-project limit was reached and the owner asked for a different database. Guardrails: none weakened; RLS stays enabled with no policies, access only through `DATABASE_URL` on the server.
- **Tests and evals.** 26 unit tests, 7 Postgres integration tests on PGlite, 62-case eval deploy gate (`evals/pilot.eval.test.ts`, table in `evals/EVALS.md`), maker-checker script.
- **Evals on real Postgres.** `npm run evals` now runs the 62 cases twice: on the memory store and on PGlite with the real migration (`EVAL_STORE=pglite`).
  Why: the memory store hid three database bugs (below). Revert: drop the second command in the `evals` script.
- **`npm run replay`** (`scripts/replay-day.ts`): dry run of a full pilot day (decide, report, open fills, after-open, stop hit, settle) against fixtures, no network.
- Docs: AGENTS.md, CLAUDE.md, README, PROJECT_CONTEXT, GUARDRAILS, company, icp, ARCHITECTURE, DATA_ARCHITECTURE, DATA_MODEL, COST, DESIGN, DEPLOYMENT, RUNBOOK, PREBUILD_PACK, ADRs 0001 to 0008.

### Fixed (found by the evals before first deploy)
- `preOrderCheck` passed an order when cash was NaN. It now fails closed on any non-finite or non-positive input. Guardrail 4.
- `PaperUrlError` threw while formatting an invalid URL. It now reports the bad value safely. Guardrail 1.
- Postgres `IN` filters passed a JS array in a driver-specific way (PGlite rejected it). Now bound as JSON text, the same on every driver.
- The one-trade-per-candidate unique index was partial (`where candidate_id is not null`), which Postgres cannot use as an `ON CONFLICT` target, so decide failed on real Postgres. It is now a plain unique index (NULLs stay distinct). Guardrail 9.
- `sources.id` column line was lost when GlobeNewswire was removed from the migration; restored.
- DATE columns are returned as `YYYY-MM-DD` strings on every driver.
- First-day report printed dashes for the portfolio line; it now says the portfolio is not measured yet.
- `.env.example` placeholder for `DATABASE_URL` looked like a credential and tripped the secret guard; it is now blank with a comment.
