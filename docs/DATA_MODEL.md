# Data model

Source of truth for the schema: `db/migrations/0001_init.sql` (built). Every table below exists there. RLS is enabled on every table with no policies (service role only).

```mermaid
erDiagram
  sources ||--o{ news_items : "source_id"
  sources ||--o{ candidates : "source_id"
  sources ||--o{ trades : "source_id"
  news_items ||--o{ candidates : "news_item_id"
  news_items ||--o{ trades : "news_item_id"
  candidates ||--o| trades : "candidate_id (unique)"
  trades ||--o{ orders : "trade_id"
  orders ||--o| fills : "order_id (unique)"
  trades ||--o{ fills : "trade_id"
  trades ||--o{ trust_history : "trade_id"
  emails ||--o{ config_versions : "email_id"
  emails ||--o{ format_contracts : "email_id"
  ticker_stats }o--o{ candidates : "ticker + trade_date (logical)"
  event_type_stats ||--o{ trust_history : "entity_id (logical)"
```

## Tables

| Table | Key | Important fields and constraints | Written by |
|---|---|---|---|
| `sources` | `id` text | `prior_trust`, `trust` in [0,1], `n`, `wins`, `enabled`, `last_fetch_status` (ok/empty/error/skipped), `last_fetch_note` | seed, ingest, settle |
| `event_type_stats` | `event_type` | same trust fields per event type | seed, settle |
| `news_items` | `id` uuid; unique (`source_id`,`external_id`) | `url` not null, `published_at` not null, `tickers[]`, `content_hash` (dedupe), `raw` jsonb; index on `published_at` | ingest |
| `ticker_stats` | (`ticker`,`trade_date`) | `price`, `prev_close`, `adv20_usd`, `tradable`, `is_common_stock`, `sector` | decide |
| `candidates` | `id`; unique (`news_item_id`,`ticker`,`trade_date`) | `status` (candidate_status), `stage`, `reject_reason`, `analysis` jsonb (validated LLM JSON), `score`, `source_trust`, `event_prior`, `min_score_used`, `gate` jsonb (every check), `injection`, `ticker_evidence`, `preopen_move_pct`, `is_held`, `priority`, `prompt_version`, `model` | decide |
| `trades` | `id`; unique `candidate_id` | `reason` not null, `source_url` not null, `news_published_at` not null (check `trade_has_evidence`), `score`, `trust_used`, `gate_result`, `config_version`, `entry_date`, `planned_exit_date`, `planned_exit_mode` (open/close), `target_qty` > 0, fills, P&L, `spy_return_pct`, `excess_return_pct`, `learned`, `dry_run` | decide, after-open, settle, final-flatten |
| `orders` | `id`; unique `client_order_id` | `client_order_id` = `anc-<trade uuid>-<purpose><n>`, `purpose` (entry/oco/exit/trim), `status`, `alpaca_order_id`, `raw` | all trading jobs |
| `fills` | `id`; unique `order_id` | `qty`, `price`, `filled_at` | after-open, settle |
| `positions_snapshots` | bigserial | `ticker`, `qty`, `market_value`, `pct_of_equity` | after-open, settle |
| `equity_snapshots` | bigserial; unique (`trade_date`,`label`) | `label` (baseline/after-open/settle), `equity`, `cash`, `spy_price` | after-open, settle |
| `config_versions` | `version` int | `config` jsonb, `patch`, `before`, `source` (default/email/system), `email_id`, `applied_by`, `effective_from` | seed, mail-poll |
| `format_contracts` | `version` int | `contract` jsonb (subject templates, tag, recipient, send time, sections, max words) | seed, mail-poll |
| `emails` | `id`; unique `message_id` | `from_addr`, `subject`, `auth_results` (topmost header), `verified`, `verify_reason`, `body_text`, `status`, `parsed`, `outcome`, `ack_sent` | mail-poll |
| `outbound_emails` | `id`; unique `dedupe_key` | `kind` (report/ack), `to_addr`, `subject`, `body`, `validation` (first + final validator result), `status` (sent/blocked/failed/dry_run) | report, mail-poll |
| `llm_calls` | bigserial | `cost_date`, `purpose`, `model`, `prompt_version`, `input_tokens`, `output_tokens`, `cost_usd`, `ok`, `error` | every LLM call |
| `trust_history` | bigserial | `entity_kind` (source/event_type), `entity_id`, `before`, `after`, `n`, `wins`, `win`, `excess_return_pct`, `trade_id` | settle |
| `events` | bigserial | `job`, `run_key`, `step`, `level` (info/warn/error/halt), `input_summary`, `output`, `reasoning` (redacted) | all jobs |
| `job_runs` | `id`; unique `run_key` | `job`, `status` (job_status), `summary`, `error` | all jobs |
| `state` | `key` | cursors (`ingest_cursor:*`, `imap_cursor`, `last_decide_cutoff`, `decide_state:<date>`), caches (`calendar`, `assets`), `reconciler_breaches`, `loop_health` | jobs |

## Enums and statuses

- **trade_status:** `planned` -> `entry_submitted` -> `open` -> `exit_submitted` -> `closed`; side exits: `not_filled` (entry order expired/cancelled/rejected with zero fill), `rejected` (broker refused), `cancelled`.
- **candidate_status:** `new` -> (`prefilter_rejected` | `scored` | `unsure` | `error`) -> (`accepted` | `rejected`).
- **job_status:** `running`, `ok`, `partial` (chunked job, call again), `failed`, `skipped` (not a trading day or already done).
- **email status:** `ignored` (not verified), `applied`, `not_applied`, `unsure` (ambiguous, asked), `parse_error`.
- **outbound status:** `sent`, `blocked` (validator could not fix), `failed` (SMTP), `dry_run`.

## Where other things live

- Prompts: `/prompts/*.ts` (versioned; version stored on every candidate and `llm_calls` row).
- Eval cases: `/evals/pilot.eval.test.ts` (table in `evals/EVALS.md`), unit tests in `/tests`.
- Logs: `events`, `job_runs`, `llm_calls` tables; Vercel function logs (no secrets logged; `redact()` in `lib/jobs/context.ts`).

## Migration notes

- `0001_init.sql` is idempotent (`if not exists`, `on conflict do nothing`). Apply once with `npm run db:migrate` (uses DATABASE_URL) or paste into the Neon SQL editor.
- Seeds: 4 sources (EDGAR 0.80, Alpaca News 0.60, Finnhub 0.55, PR Newswire RSS 0.45) and 13 event types. GlobeNewswire RSS was dropped (403 to automated clients, ADR 0001).
- Config v1 and format contract v1 are inserted by code on first run (`ensureSeeded`), from `lib/config.ts` and `lib/email/format.ts`.
