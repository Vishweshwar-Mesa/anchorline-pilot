# Project context

Read this and the whole [CHANGELOG.md](../CHANGELOG.md) before touching anything. Update both on every change.

## What and for whom

An automated, news-driven paper-trading pilot for Anchorline Capital, a family office in Coimbatore serving 14 families. The investment head (Karthik) gets an evening report before every US open and can change conditions by email. Paper money only ($100,000 in an Alpaca paper account). Pilot window: Mon 14 to Fri 18 Dec 2026 (US trading days). Target: at least 20 completed trades, each with a written reason, a source URL and a timestamp, and never an invented reason.

## Status (18 Dec 2026, 18:00 IST)

**Pilot extended to 31 Dec 2026** (owner decision, 18 Dec): `PILOT_END=2026-12-31` in Vercel production. No new buys on the 24 Dec half day. 17 Dec: FEIM and ESLT bought and sold the same day (+$81.05); 9 of 20 completed; equity $99,485.41.


| Area | State |
|---|---|
| Code: pipeline, risk gate, broker adapter, jobs, email, learning loop | Built, tested |
| Dashboard: tool with left sidebar. Views `/` overview, `/owner` Mr Anand, `/karthik`, `/committee`, `/families` + `/family/01..14` (one representative each, capacity 50); admin `/admin/orders`, `/admin/runs`, `/admin/roi`, `/admin/logs`, `/admin/sources`; `/demo`, `/api/health`. No login | Redesigned 15 Dec with a live home page, GSAP motion and charts (equity vs SPY, funnel, reasons, trade cards, cost by model with limits, trust, job grid); every chart has a table view and an empty state; renders an error state with no DB. See `docs/DESIGN.md` |
| Unit + integration tests | 51/51 |
| Evals (deploy gate) | 82/82 on the memory store and on real Postgres (PGlite, in CI), including a performance and load suite (600 news items) |
| Replay of a full pilot day (`npm run replay`) | End-to-end test with assertions; runs in CI on every push (it had been broken since 16 Dec by a vitest import in the harness; fixed 17 Dec) |
| Testing map | `docs/TESTING.md`: the seven Atlassian test types mapped to files and commands, the brief's acceptance matrix, misuse tests, exploratory session notes |
| Live trades | 16 Dec: 7 bought at the open and 7 sold the same day (3 time exits, 4 stop-loss exits), day P&L -$594.72, equity $99,405.28. 7 of 20 completed; 15 Dec's 3 orders expired unfilled |
| Database | Neon Postgres `anchorline-pilot-db` (US East, iad1), created through the Vercel Marketplace and connected to the project; migration applied (19 tables, RLS on all); sources seeded |
| GitHub repo | github.com/Vishweshwar-Mesa/anchorline-pilot (public); CI green |
| Vercel deploy | Live at https://anchorline-pilot-vish.vercel.app (no login), DB `ok`. Set: `DATABASE_URL`, `ALPACA_KEY_ID`, `ALPACA_SECRET_KEY` (paper, verified: ACTIVE, $100,000, 0 orders), `SEC_USER_AGENT`, `CRON_SECRET`, `DRY_RUN=true`, `KARTHIK_EMAIL`, pilot dates. Gmail pilot mailbox set and verified. `ANTHROPIC_API_KEY` set and verified; `DRY_RUN=false` (paper orders from the 15 Dec decide). Code default is Gemini primary; production sets `LLM_PRIMARY=anthropic` (Claude primary, Gemini backup) because Gemini latency (0.8-27 s, Flash timeouts) put the morning window at risk in the 15 Dec shadow run. Finnhub key set and verified, `FINNHUB_API_KEY` (optional) |
| Shadow run (real services, no orders) | 15 Dec 17:45 IST: all 4 feeds ok, 230 LLM calls $0.09, 1 would-be order (TSLA), report ok. Repeat any time with `npm run shadow` |
| Scheduled jobs | GitHub secrets `CRON_SECRET` and `JOB_BASE_URL` set; job endpoint returns 401 without the secret; GitHub cron had not fired by 15 Dec 17:40 IST (manual dispatch works), so Vercel Cron is the backup (`vercel.json`, once a day per job) |
| Live feed test | `ingest` on production, 15 Dec 16:46 IST: EDGAR 196, Alpaca News 600, PR Newswire 20 items; Finnhub key added later the same day |
| Smoke test (1 share, market hours) | Skipped: the paper account is clean (0 orders) and a reset now would risk pilot trades; covered by evals and replay |
| Post-deploy smoke test (`npm run smoke`, `.github/workflows/smoke.yml`) | Read-only: 32 checks (every page opens, no leaks, 404/401 where expected, 10 s budget); 32/32 on 17 Dec; runs after each production deploy and every 6 h |

## Components map (as built)

| Actor | Trigger | Input | Context | Processing | AI | Output |
|---|---|---|---|---|---|---|
| System (decide) | Vercel Cron 08:00-08:59 ET (chained, self-continuing); GitHub cron 08:13 ET as second | EDGAR 8-K Atom, Alpaca News, Finnhub, PR Newswire RSS (`lib/news/sources.ts`) | Source trust, event priors, config version, market facts (`lib/market.ts`) | Prefilter: dedupe, staleness, ticker evidence, injection scan (`lib/news/prefilter.ts`) | Gemini Flash-Lite first pass, Gemini Flash full analysis, Claude backup; JSON only, no tools (`lib/llm/analyst.ts`) | Deterministic score, risk gate, market day buy queued for the open in Alpaca paper (`lib/risk/gate.ts`, `lib/jobs/decide.ts`) |
| System (after-open, settle, final-flatten) | Cron | Broker orders, fills, positions | Trades table, hold rule | Reconciler, OCO protection, exits, P&L vs SPY (`lib/jobs/lifecycle.ts`) | none | Closed trades, trust updates (`lib/trust.ts`), equity snapshots |
| Karthik (email) | Mail poll every 30 min | Gmail IMAP | Sender verification: From exact + aligned dkim/spf pass in the topmost Gmail header (`lib/email/verify.ts`) | Patch schema, hard ceilings (`lib/config.ts`) | Gemini Flash (Claude Sonnet backup) parses the email into a schema; code applies it | New config version, ack email, enforce job |
| Karthik (report) | Cron 09:02 ET (19:32 IST, +09:19 backup) | Stored facts only | Format contract (`lib/email/format.ts`) | Format validator, auto-fix, re-validate | none | Evening email to `KARTHIK_EMAIL` only |
| Anyone | Opens the URL | Postgres | none | Read-only queries (`lib/dashboard/data.ts`) | none | Public dashboard |

Human gate: Karthik reads the report and changes conditions by email. There is no per-trade approval (ADR 0003).

## Open items (ASSUMED or not yet done)

Trades: 15 Dec buys (3) expired unfilled (auction orders; fixed). Conditions v3 for 16-18 Dec: up to 10 buys a day, 1-day hold, liquidity $15M+, 10% cap, 15% cash floor. Capacity 30 buys over 3 days; reaching 20 completed depends on enough news clearing the score floor (0.50), which is not lowered further.

Audit 15 Dec items: all fixed (see CHANGELOG "A-to-Z audit"), except:
- Dashboard loaders read large tables; cached 30 s, should aggregate in SQL.
- GitHub scheduled runs started firing on 15 Dec evening, but delivered 15 Dec's schedule ~17 hours late on 16 Dec (01:00-02:30 ET). Jobs now refuse to run outside their New York window, so late or early triggers are harmless. Vercel Cron remains the primary scheduler; a supervisor (hourly on Vercel, every 30 min on GitHub) re-runs anything missed or failed, with a 4-attempt stop rule.

1. **Late start.** The build ran into 15 Dec IST, after the 13 Dec deadline; 14 Dec was missed. The first possible trading run is decide at 18:45 IST on 15 Dec, so at most 4 trading days remain. Reaching 20 completed trades with a 3-day hold is unlikely without invented reasons, which the system will not do. The pace controller lowers min_score (floor 0.50) but never invents trades.
2. **ASSUMED: holding rule.** Entry day is day 1; sell at the open of day 3; anything past 18 Dec closes at the 18 Dec close (ADR 0007).
3. **ASSUMED: "9.9% after drift trimmed".** Read as: 9.9% is inside the 10% cap and is not trimmed; above the cap it is trimmed to 80% of the cap (ADR 0007).
4. **ASSUMED: final flatten time.** 15:04 ET (+15:29 backup), not 02:15 IST (15:45 ET), because MOC is rejected after 15:50 ET and cron can be late (ADR 0004).
5. **ASSUMED: FAMILY_SHARE_PCT.** Default 100/14 (equal split) until Anchorline gives family 07's share.
6. **ASSUMED: trust priors.** EDGAR 8-K 0.80, Alpaca News 0.60, Finnhub 0.55, PR Newswire 0.45; event priors by type (migration seeds).
7. **Cost thresholds (owner: lowest burn, nothing above Sonnet).** LLM alert $1/day, kill $3/day; at most 24 full analyses a day; Haiku first pass with thinking off; only Haiku or Sonnet model ids accepted.
8. **ASSUMED: email trust needs alignment.** dkim or spf must pass and align with the From domain, read from the topmost `mx.google.com` header, because the school domain's DMARC is `p=none` and spoofed mail is delivered (ADR 0005).
9. **ASSUMED: icp.md** is "not applicable" (internal pilot, no market).
10. **Data source caveats.** Alpaca News works on the free plan (verified 15 Dec, HTTP 200). Finnhub free tier is for personal use. GlobeNewswire RSS returned 403 and was dropped (ADR 0006).
11. **Maker-checker.** `npm run evals:checker` runs a second model over the eval table; it is SKIPPED in CI unless `ANTHROPIC_API_KEY` is a GitHub secret.
12. **Weak guardrails** listed in GUARDRAILS.md: injection regex, common-stock heuristic, sector names from Finnhub, adverse-news exits.
13. **Smoke test.** Must be 1 share in US market hours, then the paper account must be reset. Because the pilot window is already open, the reset also wipes any pilot trades placed before it: do the smoke test before the first live decide, or skip it and rely on the evals and replay.
14. **Changelog commit hook** (optional in the brief) not added.
15. **Screenshots** for DESIGN.md are taken after deploy.

## Session handoff

- Gate: `npm run lint && npm test && npm run evals` (evals run twice: memory store and PGlite Postgres).
- Next: owner adds `ANTHROPIC_API_KEY` and the Gmail pair to `.env` -> verify and push them to Vercel (never printed) -> redeploy -> set GitHub secrets `CRON_SECRET`, `JOB_BASE_URL` -> trigger `mail-poll` and `decide` by hand (`workflow_dispatch`) with `DRY_RUN=true` -> check `/api/health` -> set `DRY_RUN=false` before 18:45 IST.
- Never: live Alpaca host or keys, emails to anyone but `KARTHIK_EMAIL`, secrets in the repo, weakening a test.
