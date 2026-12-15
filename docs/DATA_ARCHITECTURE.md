# Data architecture (how data moves)

```mermaid
flowchart TD
  subgraph IN[Sources in]
    E[SEC EDGAR 8-K Atom feed]
    A[Alpaca News API]
    F[Finnhub general + company news]
    R[GlobeNewswire / PR Newswire RSS]
    M[Gmail INBOX via IMAP]
    B[Alpaca paper: account, positions, orders]
    D[Alpaca market data: snapshots, daily bars, assets]
  end
  E & A & F & R -->|ingest job| NI[(news_items)]
  NI -->|prefilter: url, timestamp, fresh, dedupe, ticker evidence, injection scan| C[(candidates)]
  D -->|price, ADV20, pre-open move, tradable, common stock| TS[(ticker_stats)]
  TS --> C
  C -->|untrusted text in delimiters| LLM1[Anthropic triage model]
  LLM1 -->|JSON, schema-validated| C
  C -->|near threshold| LLM2[Anthropic thesis model]
  LLM2 --> C
  C -->|score + risk gate - code| T[(trades)]
  T -->|client_order_id contains trade id| O[(orders)]
  O -->|paper URL asserted| B
  B -->|reconcile| O & FL[(fills)] & EQ[(equity_snapshots)] & PS[(positions_snapshots)]
  T -->|settle: excess return vs SPY| TH[(trust_history)]
  TH --> SR[(sources / event_type_stats)]
  SR --> C
  M -->|verify sender + DKIM/SPF| EM[(emails)]
  EM -->|verified only, untrusted text| LLM3[Anthropic email parser]
  LLM3 -->|patch JSON, validated vs ceilings| CV[(config_versions)] & FC[(format_contracts)]
  T & O & EQ & EM & CV --> REP[report composer -> format validator]
  REP --> OB[(outbound_emails)] --> SMTP[Gmail SMTP -> Karthik only]
  T & O & EQ & SR & TH & CV & EM & LC[(llm_calls)] & JR[(job_runs)] --> DASH[Dashboard pages]
  LLM1 & LLM2 & LLM3 --> LC
```

## Stores

| Store | Holds | Read | Write | Retention | Backup |
|---|---|---|---|---|---|
| `news_items` | Headline, summary, URL, timestamp, tickers of public news | jobs, dashboard (server) | ingest | pilot + 90 days | Neon point-in-time restore (free tier: short history window); export with pg_dump at pilot end |
| `candidates` | Scored news, LLM JSON, gate result, reject reason | jobs, dashboard | decide | same | same |
| `trades`, `orders`, `fills` | Reason ledger and order trail | jobs, dashboard | decide, after-open, settle, final-flatten | permanent for audit | same |
| `equity_snapshots`, `positions_snapshots` | Portfolio values over time | dashboard, report | after-open, settle | permanent | same |
| `sources`, `event_type_stats`, `trust_history` | Trust weights and every change | decide, dashboard | settle | permanent | same |
| `config_versions`, `format_contracts` | Every config and format version with before/after | all jobs | mail-poll | permanent | same |
| `emails`, `outbound_emails` | Raw inbound text, auth header, parse, outcome; outgoing emails and validation | dashboard (subject/from/outcome only), report | mail-poll, report | pilot + 90 days | same |
| `llm_calls`, `events`, `job_runs`, `state` | Cost, audit trail, job status, cursors and halts | dashboard, jobs | all jobs | pilot + 90 days | same |

Access: only server code holding `DATABASE_URL` (a Vercel env var) reads or writes. There is no public database key at all; RLS is also on with no policies as defence in depth.

## Personal data (DPDP)

- No client personal data enters the system. The family view uses a synthetic label ("Family 07") and a configured share.
- Email addresses enter through `emails.from_addr` (Karthik's work address and any stranger who writes). Bodies of ignored emails are stored for audit only and never shown on the dashboard (only sender, subject and the "ignored" outcome).
- Deletion: at pilot end, run `delete from emails; delete from outbound_emails;` (listed in docs/RUNBOOK.md) or the 90-day retention cleanup.

## What leaves to third parties

| Data | Goes to | Why |
|---|---|---|
| Public article text (untrusted, delimited) | Anthropic API; Google Gemini API only when an Anthropic call fails | Scoring |
| Text of verified Karthik emails | Anthropic API; Google Gemini API only when an Anthropic call fails (free-tier Gemini keys may let Google use inputs to improve its products) | Parsing condition changes |
| Orders (symbol, qty, side, client_order_id) | Alpaca paper | Execution |
| Evening reports and acknowledgements | Gmail SMTP to KARTHIK_EMAIL only | Reporting |
| Contact email in User-Agent | SEC EDGAR | Required by SEC fair-access policy |

## Source of truth

| Fact | Source of truth |
|---|---|
| Orders, fills, positions, cash, equity | Alpaca paper account (reconciled into `orders`, `fills`, snapshots) |
| Why a trade was made, which news, score, gate result | `trades` + `candidates` |
| Current conditions | latest row of `config_versions` |
| Trust weights | `sources` / `event_type_stats`, history in `trust_history` |
| What was emailed | `outbound_emails` |
