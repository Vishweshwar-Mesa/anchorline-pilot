# AGENTS.md

**Any account (human or AI) must read `docs/PROJECT_CONTEXT.md` and the whole `CHANGELOG.md` before touching anything, and must update both on every change.**

## What this is

An automated, news-driven paper-trading pilot for Anchorline Capital (a family office in Coimbatore, 14 families).
It reads public news and SEC filings, scores them with an LLM that has no tools, passes every idea through a
deterministic risk gate written in code, and places orders in an **Alpaca PAPER account only** ($100,000 of pretend money).
It emails the investment head (Karthik) an evening report before every US open, follows verified condition-change
emails from him, learns which news sources to trust, and publishes a public no-login dashboard.

Pilot window: 14 to 31 Dec 2026 (US trading days; extended from 18 Dec by the owner on 18 Dec; no new buys on the 24 Dec half day). Outside the window it runs in DRY_RUN and never sends orders.

## Build and run

```bash
npm ci
cp .env.example .env        # fill in values locally; never commit .env
npm run lint                # typecheck + live-host grep + secret grep
npm test                    # unit tests (risk gate, config validator, trust, email, format)
npm run evals               # deploy gate: eval harness against mock broker + fixtures
npm run dev                 # dashboard on http://localhost:3000
npm run replay              # dry-run replay of a full pilot day against fixtures (no network)
npm run smoke               # read-only smoke test of the live site (pages, leaks, 404/401, time budget)
```

Jobs are HTTP endpoints `POST /api/jobs/<name>` guarded by `Authorization: Bearer $CRON_SECRET`, triggered by
`.github/workflows/jobs.yml`. Names: `mail-poll`, `ingest`, `decide`, `report`, `after-open`, `final-flatten`, `settle`.

## Architecture (short)

Pipeline, not an agent: `news in -> code prefilter -> LLM analyst (JSON only, no tools) -> deterministic score ->
risk gate (code) -> broker adapter (paper URL asserted) -> reconcile -> report -> trust update`.
See `docs/ARCHITECTURE.md`, `docs/DATA_ARCHITECTURE.md`, `docs/DATA_MODEL.md`.

Code map:
- `lib/config.ts` defaults, patch schema, hard ceilings, validator
- `lib/risk/*` gate, sizing, hold rule, reconciler, kill switches, pace controller
- `lib/scoring.ts`, `lib/trust.ts` deterministic score and learning loop
- `lib/broker/*` Alpaca paper adapter and mock broker
- `lib/news/*` EDGAR, Alpaca News, Finnhub, RSS fetchers and the prefilter
- `lib/llm/*` Anthropic client, cost logging, analyst and email parser
- `lib/email/*` IMAP/SMTP, sender verification, format contract + validator, report and ack composers
- `lib/jobs/*` one file per job, all idempotent through `job_runs.run_key`
- `lib/store/*` storage interface with Postgres (Neon) and in-memory implementations
- `app/*` dashboard (`/karthik`, `/family/07`, `/owner`, `/demo`, `/api/health`)
- `prompts/*` versioned prompts; `evals/*` deploy-gate evals; `tests/*` unit tests

## Guardrails that must stay true

1. Only the Alpaca **paper** trading host is ever called; every trading call asserts it; the live trading host string appears nowhere in the repo (CI grep fails the build).
2. The LLM has no tools and never places, sizes or cancels orders; its output is schema-validated; anything else is rejected.
3. Every order has a stored trade row with reason, source URL and timestamp; `client_order_id` contains the trade id.
4. No position above the cap (default 10%) and never below the cash floor; checked before every order and re-checked by the reconciler.
5. Max hold enforced by the exit planner and independently by the reconciler.
6. Only email from `KARTHIK_EMAIL` with dkim=pass or spf=pass (topmost Gmail Authentication-Results) is acted on. Everything else is stored and listed, never acted on.
7. Every outgoing email passes the format validator; a failing email is fixed and re-validated, never sent as is; recipients are only `KARTHIK_EMAIL`.
8. Messages are written from recorded outcomes, never from intent ("NOT applied", "not filled", "feed failed").
9. Jobs are idempotent (run keys + deterministic client_order_id); a duplicate cron trigger never double-trades.
10. Kill switches in code: daily loss 2%, drawdown 5%, LLM spend kill, paper-URL failure, reconciler breach.
11. No secret in the repo, logs, emails or the dashboard.

## Working rules

- Read `docs/PROJECT_CONTEXT.md` and `CHANGELOG.md` first. Update both on every change (what, why, how, guardrails affected, how to revert).
- Run `npm run lint && npm test && npm run evals` before committing. Never weaken a test to turn it green.
- Update `docs/GUARDRAILS.md` (audit) and the three architecture docs whenever code changes what they describe. Every box in a diagram must exist in code; unbuilt parts are marked planned.
- Do not hard-code model ids, thresholds or colours outside config/tokens.
- Voice for anything sent to Karthik: `docs/company.md` (short lines, plain words, no hype, no em dashes).
- **GitHub sync rule:** after every change, in order: (1) update `docs/PROJECT_CONTEXT.md` and `CHANGELOG.md`, (2) run the guardrail audit (`npm run lint && npm test && npm run evals`), (3) commit with a clear message, (4) push to `github.com/Vishweshwar-Mesa/anchorline-pilot`. A change is not finished until it is on GitHub. Before every push confirm `.env` is ignored and no keys, tokens, passwords or personal data are in the diff.
