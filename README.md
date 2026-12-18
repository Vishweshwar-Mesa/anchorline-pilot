# Anchorline Pilot

A news-driven paper-trading pilot for Anchorline Capital. It reads public news and SEC filings, scores each idea with an LLM that has no tools, passes every idea through a risk gate written in code, and places orders in an **Alpaca paper account only** ($100,000 of pretend money). Every evening before the US open it emails the investment head a plain report. It follows verified condition-change emails from him, learns which news sources to trust, and publishes a no-login dashboard.

Pilot window: 14 to 31 Dec 2026 (US trading days; extended from 18 Dec by the owner on 18 Dec; no new buys on the 24 Dec half day). Outside the window, and whenever `DRY_RUN` is not `false`, it never sends orders.

> Paper money, not investment advice. The code refuses to run against any Alpaca host other than the paper host.

## Pages (public, no login)

| Path | For | What it shows |
|---|---|---|
| `/karthik` | Investment head | Portfolio vs SPY, every trade with its reason and source, what was rejected and why, conditions, emails, costs, job health |
| `/family/07` | One of the 14 families | Their share of the result in plain words |
| `/owner` | Mr Anand (owner) | Simple summary: four numbers, portfolio vs SPY chart, cash vs invested, one plain paragraph. Feeds, jobs, LLM spend and the learning loop are on `/karthik` |
| `/demo` | Anyone | A fixture walkthrough that works without a database |
| `/api/health` | Monitoring | 200 when the DB and the last jobs are healthy, 503 otherwise |

## How it works

```
news in -> code prefilter -> LLM analyst (JSON only, no tools) -> deterministic score
        -> risk gate (code) -> broker adapter (paper URL asserted) -> reconcile -> report -> trust update
```

Full detail: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md), [docs/DATA_ARCHITECTURE.md](docs/DATA_ARCHITECTURE.md), [docs/DATA_MODEL.md](docs/DATA_MODEL.md), guardrail audit in [docs/GUARDRAILS.md](docs/GUARDRAILS.md), decisions in [docs/decisions/](docs/decisions/).

## Run it locally

```bash
npm ci
cp .env.example .env        # fill in values; .env is git-ignored
npm run lint                # typecheck + live-host grep + secret grep
npm test                    # unit tests + Postgres integration tests (PGlite, no server needed)
npm run evals               # deploy gate: 62 cases, run on the memory store AND on real Postgres (PGlite)
npm run replay              # dry run of a full pilot day against fixtures (no network)
npm run smoke               # read-only smoke test of the live site (pages, leaks, 404/401, time budget)
npm run db:migrate          # apply db/migrations/*.sql to DATABASE_URL
npm run dev                 # dashboard on http://localhost:3000
```

## Environment variables (names only; values live in `.env` locally and in Vercel)

| Name | Required | What |
|---|---|---|
| `DATABASE_URL` | yes | Neon pooled Postgres connection string |
| `ALPACA_KEY_ID`, `ALPACA_SECRET_KEY` | yes | Alpaca **paper** keys |
| `ALPACA_BASE_URL` | no | Must be the paper URL if set; anything else is refused |
| `ANTHROPIC_API_KEY` | yes | LLM analyst and email parser |
| `FINNHUB_API_KEY` | yes | Finnhub company news and sector |
| `GMAIL_USER`, `GMAIL_APP_PASSWORD` | yes | Pilot mailbox (IMAP read, SMTP send) |
| `SEC_USER_AGENT` | yes | EDGAR requires a contact in the User-Agent |
| `KARTHIK_EMAIL` | yes | The only trusted sender and the only recipient |
| `CRON_SECRET` | yes | Bearer token for `POST /api/jobs/<name>` |
| `DRY_RUN` | yes | `false` only inside the pilot window |
| `PILOT_START`, `PILOT_END` | no | Defaults 2026-12-14 and 2026-12-31 (extended from 18 Dec) |
| `TRIAGE_MODEL`, `THESIS_MODEL`, `EMAIL_MODEL` | no | Model ids; only Haiku or Sonnet ids are accepted, anything else falls back to the default |
| `DAILY_LLM_ALERT_USD`, `DAILY_LLM_KILL_USD` | no | Defaults 1 and 3 |
| `FAMILY_SHARE_PCT`, `DASHBOARD_URL`, `SEND_EMAIL_IN_DRY_RUN` | no | Report and dashboard options |

## Jobs

`POST /api/jobs/<name>` with `Authorization: Bearer $CRON_SECRET`, triggered by [.github/workflows/jobs.yml](.github/workflows/jobs.yml) on weekdays. Names: `mail-poll`, `ingest`, `decide`, `report`, `after-open`, `final-flatten`, `settle`. Every job is idempotent: a duplicate trigger never double-trades. Times and reasons: [docs/decisions/0004-schedule-and-timing.md](docs/decisions/0004-schedule-and-timing.md).

## Manual steps (cannot be automated)

1. Create the Neon project and copy the pooled connection string into `.env`.
2. Create Alpaca **paper** keys. Never live keys, never a live brokerage application.
3. Create the Gmail app password (2-step verification on, IMAP on).
4. After the 1-share smoke test, reset the paper account in the Alpaca dashboard so the pilot record starts clean.
5. Record the one-minute demo video.

Deployment and operations: [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md), [docs/RUNBOOK.md](docs/RUNBOOK.md). Project status and open items: [docs/PROJECT_CONTEXT.md](docs/PROJECT_CONTEXT.md). History: [CHANGELOG.md](CHANGELOG.md).
