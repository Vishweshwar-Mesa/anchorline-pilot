# Tech architecture

Status legend: **built** = exists in code and is tested; **planned** = not built yet. Every box below maps to a file.

```mermaid
flowchart LR
  subgraph GH[GitHub]
    CI[ci.yml: lint, tests, evals, live-host grep]
    CRON[jobs.yml: UTC cron -> POST /api/jobs/*]
  end
  subgraph VERCEL[Vercel Hobby - Next.js App Router]
    JOBS[/api/jobs/[job]: mail-poll, ingest, decide, report, after-open, final-flatten, settle/]
    DASH[Dashboard: /karthik /family/07 /owner /demo]
    HEALTH[/api/health/]
    subgraph CORE[Core we own - lib/]
      PRE[news prefilter - code]
      LLM[LLM analyst + email parser - no tools, JSON schema]
      SCORE[deterministic score]
      GATE{{RISK GATE - code only}}
      BROKER[broker adapter - paper URL asserted]
      RECON[reconciler + kill switches]
      TRUST[learning loop]
      FMT[format contract validator]
    end
  end
  subgraph EXT[Rented services]
    ALP[Alpaca PAPER trading API]
    ALPD[Alpaca market data + News]
    SEC[SEC EDGAR]
    FH[Finnhub free]
    RSS[Public RSS]
    ANT[Anthropic API]
    GEM[Google Gemini API: primary, Flash only]
    GM[Gmail IMAP/SMTP]
    SB[(Neon Postgres)]
  end
  SECRETS[[Secrets: Vercel env vars + GitHub Actions secrets only]]
  CRON --> JOBS
  JOBS --> PRE --> LLM --> SCORE --> GATE --> BROKER --> ALP
  SEC & ALPD & FH & RSS --> PRE
  LLM --> ANT
  LLM -.->|only if the Anthropic call fails| GEM
  BROKER --> RECON --> TRUST
  JOBS --> FMT --> GM
  GM --> JOBS
  JOBS <--> SB
  DASH --> SB
  HEALTH --> SB
  SECRETS -.-> JOBS
```

The LLM box has no arrow to the broker. Only the risk gate can create an order intent, and only the broker adapter can send it.

## Tech stack

| Layer | Tool | Why chosen | Version |
|---|---|---|---|
| Frontend + API | Next.js App Router (TypeScript) | One deploy for dashboard and job endpoints; server components keep keys server-side | 16.x |
| Hosting | Vercel Hobby | Free, public URL, deploy on push | n/a |
| Database | Neon serverless Postgres | Free tier, plain Postgres, pooled connections for serverless | node-postgres (pg) 8.x |
| LLM | Primary: Google Gemini (first pass `gemini-3.5-flash-lite`, full analysis + email `gemini-3.5-flash`). Backup: Anthropic (`claude-haiku-5-5` / `claude-sonnet-5-5`), used only when a Gemini call fails (`FallbackProvider`) | Case brief names no vendor; owner chose Gemini first. Flash-class and Haiku/Sonnet only (code-enforced) | Gemini via REST; @anthropic-ai/sdk 1.x |
| Broker + market data | Alpaca paper REST, Alpaca data REST | Brief mandates Alpaca paper | REST v2 |
| News | SEC EDGAR, Alpaca News, Finnhub free, GlobeNewswire/PR Newswire RSS | Official and free | n/a |
| Email | Gmail IMAP (imapflow) + SMTP (nodemailer) with app password | Dedicated mailbox, no OAuth app needed | imapflow 2.x, nodemailer |
| Validation | zod | Schema-validate every LLM output and config patch | 4.x |
| Tests/evals | vitest | Fast, TS-native | 5.x |
| Scheduling + CI | GitHub Actions | Free cron, deploy gate | n/a |

## Components

| Component | Rent or own | Owner | If it fails | Fallback |
|---|---|---|---|---|
| Risk gate (`lib/risk/gate.ts`) | Own | Build team | No entries (fail closed) | None needed; exits do not depend on it |
| News prefilter (`lib/news/prefilter.ts`) | Own | Build team | No candidates | Quiet day reported |
| LLM analyst (`lib/llm/analyst.ts`) | Rent model, own prompt | Build team | Item marked error/unsure, no trade | Quiet day; exits continue |
| Source trust loop (`lib/trust.ts`) | Own | Build team | Weights stay at last value | Priors |
| Reason ledger (`trades`, `orders`, `events`) | Own schema, rent Postgres | Build team | Jobs abort before ordering | Alpaca is source of truth for fills |
| Broker adapter (`lib/broker/alpaca.ts`) | Rent Alpaca | Alpaca | Orders not placed; job reports failure | Server-side OCO stops protect open positions |
| Email (`lib/email/*`) | Rent Gmail | Google | Report not sent; logged as failed; dashboard shows it | Dashboard |
| Scheduler (`.github/workflows/jobs.yml`) | Rent GitHub | GitHub | Job late or missed | Backup cron slots; idempotent re-runs |
| Dashboard (`app/*`) | Own UI, rent Vercel | Build team | Page error state | Last good data shown with time |

## Rent versus own, build versus buy

- **Rent:** model (Gemini, Anthropic as backup), hosting (Vercel), database (Neon Postgres), broker and market data (Alpaca), mailbox (Gmail), scheduler (Vercel Cron, GitHub Actions as second). None of these is a differentiator, and all have free or near-free tiers.
- **Own (build):** the news-scoring rubric and prompts, the deterministic risk gate, the source-trust learning loop, the reason ledger and the format validator. These are the parts the committee must be able to audit, so they live in our code and tests.
- **Not built:** no agent framework (a pipeline is enough; see ADR 0002), no human approval screen (the brief requires full autonomy; see ADR 0003).


## Recovery layers (16 Dec)

1. Primary Vercel cron per job (`vercel.json`).
2. GitHub Actions backup slots (`.github/workflows/jobs.yml`) and the Vercel handler's self-continuation (`?hop=n`).
3. Supervisor (`lib/jobs/supervisor.ts`): fired hourly 12:30-23:30 UTC by Vercel and every 30 min by GitHub; re-runs missing, failed or half-done jobs inside their New York windows (`JOB_WINDOWS_ET`).
4. Stop rule: 4 failed attempts per job per day, then `needs_attention` in the events log, the dashboard and the evening report.
5. Database: connection-failure retry only (`isConnectFailure`).
