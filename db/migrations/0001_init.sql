-- Anchorline pilot schema v1 (plain Postgres; hosted on Neon). Apply once: npm run db:migrate
-- Only server code holding DATABASE_URL can read or write. RLS is enabled with no policies as defence in depth
-- (the owner role used by the app bypasses RLS; any other role sees nothing). The browser never gets a credential.

create extension if not exists pgcrypto;

-- ---------- enums ----------
do $$ begin
  create type trade_status as enum ('planned','entry_submitted','open','exit_submitted','closed','not_filled','rejected','cancelled');
exception when duplicate_object then null; end $$;
do $$ begin
  create type job_status as enum ('running','ok','failed','skipped','partial');
exception when duplicate_object then null; end $$;
do $$ begin
  create type candidate_status as enum ('new','prefilter_rejected','scored','rejected','accepted','error','unsure');
exception when duplicate_object then null; end $$;

-- ---------- reference ----------
create table if not exists sources (
  id text primary key,                         -- 'sec_edgar_8k','alpaca_news','finnhub','rss_prnewswire'
  name text not null,
  kind text not null,                          -- filing | wire | aggregator | rss
  prior_trust numeric(5,4) not null check (prior_trust between 0 and 1),
  trust numeric(5,4) not null check (trust between 0 and 1),
  n int not null default 0 check (n >= 0),
  wins int not null default 0 check (wins >= 0),
  enabled boolean not null default true,
  last_fetch_status text,                      -- ok | empty | error | skipped
  last_fetch_at timestamptz,
  last_fetch_note text,
  updated_at timestamptz not null default now()
);

create table if not exists event_type_stats (
  event_type text primary key,
  prior_trust numeric(5,4) not null,
  trust numeric(5,4) not null,
  n int not null default 0,
  wins int not null default 0,
  updated_at timestamptz not null default now()
);

-- ---------- news ----------
create table if not exists news_items (
  id uuid primary key default gen_random_uuid(),
  source_id text not null references sources(id),
  external_id text not null,
  url text not null,
  headline text not null,
  summary text,
  body text,
  published_at timestamptz not null,
  fetched_at timestamptz not null default now(),
  tickers text[] not null default '{}',
  content_hash text not null,
  raw jsonb,
  unique (source_id, external_id)
);
create index if not exists news_items_published_idx on news_items (published_at desc);
create index if not exists news_items_hash_idx on news_items (content_hash);

create table if not exists ticker_stats (
  ticker text not null,
  trade_date date not null,
  price numeric,
  prev_close numeric,
  ref_close numeric,
  adv20_usd numeric,
  tradable boolean,
  is_common_stock boolean,
  name text,
  exchange text,
  sector text,
  note text,
  updated_at timestamptz not null default now(),
  primary key (ticker, trade_date)
);

create table if not exists candidates (
  id uuid primary key default gen_random_uuid(),
  news_item_id uuid not null references news_items(id),
  ticker text not null,
  trade_date date not null,
  source_id text references sources(id),
  status candidate_status not null default 'new',
  priority numeric,                            -- source trust + held-ticker boost; higher is scored first
  injection boolean not null default false,
  ticker_evidence boolean not null default false,
  preopen_move_pct numeric,
  is_held boolean not null default false,      -- held ticker: scored for adverse news
  reject_reason text,
  stage text,                                  -- prefilter | triage | thesis | gate
  analysis jsonb,                              -- validated LLM JSON
  direction text,
  event_type text,
  materiality numeric,
  confidence numeric,
  expected_reaction boolean,
  source_trust numeric,
  event_prior numeric,
  score numeric,
  min_score_used numeric,
  gate jsonb,                                  -- full risk-gate result with every check
  prompt_version text,
  model text,
  config_version int,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (news_item_id, ticker, trade_date)
);
create index if not exists candidates_date_idx on candidates (trade_date, status);

-- ---------- trading ----------
create table if not exists trades (
  id uuid primary key default gen_random_uuid(),
  candidate_id uuid references candidates(id),
  news_item_id uuid references news_items(id),
  ticker text not null,
  status trade_status not null default 'planned',
  reason text not null,                        -- full written reason
  thesis text,
  headline text not null,
  source_id text not null references sources(id),
  source_url text not null,
  news_published_at timestamptz not null,
  event_type text,
  score numeric not null,
  trust_used numeric not null,
  gate_result jsonb not null,
  config_version int not null,
  entry_date date not null,
  planned_exit_date date not null,
  planned_exit_mode text not null check (planned_exit_mode in ('open','close')),
  target_qty int not null check (target_qty > 0),
  qty int,
  entry_price numeric,
  entry_filled_at timestamptz,
  exit_price numeric,
  exit_filled_at timestamptz,
  exit_reason text,                            -- time | stop | take_profit | adverse_news | condition_change | final_flatten | flatten_all
  needs_oco boolean not null default false,
  pnl_usd numeric,
  return_pct numeric,
  spy_return_pct numeric,
  excess_return_pct numeric,
  learned boolean not null default false,
  dry_run boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint trade_has_evidence check (length(source_url) > 0 and length(reason) > 0)
);
create index if not exists trades_status_idx on trades (status);
-- plain unique index (NULLs stay distinct) so it can be an ON CONFLICT target; one trade per candidate
create unique index if not exists trades_one_per_candidate on trades (candidate_id);

create table if not exists orders (
  id uuid primary key default gen_random_uuid(),
  trade_id uuid not null references trades(id),
  client_order_id text not null unique,        -- always contains the trade id
  alpaca_order_id text,
  purpose text not null check (purpose in ('entry','oco','exit','trim')),
  side text not null check (side in ('buy','sell')),
  qty int not null check (qty > 0),
  order_type text not null,
  time_in_force text not null,
  order_class text,
  limit_price numeric,
  stop_price numeric,
  status text not null,                        -- dry_run | submitted | new | accepted | filled | partially_filled | canceled | expired | rejected | error
  filled_qty int,
  filled_avg_price numeric,
  submitted_at timestamptz,
  status_reason text,
  raw jsonb,
  updated_at timestamptz not null default now()
);
create index if not exists orders_trade_idx on orders (trade_id);

create table if not exists fills (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references orders(id),
  trade_id uuid not null references trades(id),
  side text not null,
  qty int not null,
  price numeric not null,
  filled_at timestamptz not null,
  unique (order_id)
);

create table if not exists positions_snapshots (
  id bigserial primary key,
  taken_at timestamptz not null default now(),
  trade_date date not null,
  ticker text not null,
  qty numeric not null,
  market_value numeric not null,
  avg_entry_price numeric,
  pct_of_equity numeric not null
);
create index if not exists positions_snapshots_idx on positions_snapshots (taken_at desc);

create table if not exists equity_snapshots (
  id bigserial primary key,
  taken_at timestamptz not null default now(),
  trade_date date not null,
  label text not null,                         -- baseline | after-open | settle | decide
  equity numeric not null,
  cash numeric not null,
  spy_price numeric,
  unique (trade_date, label)
);

-- ---------- config and email ----------
create table if not exists config_versions (
  version int primary key,
  config jsonb not null,
  patch jsonb,
  before jsonb,
  source text not null check (source in ('default','email','system')),
  email_id uuid,
  applied_by text,
  effective_from timestamptz not null default now(),
  note text,
  created_at timestamptz not null default now()
);

create table if not exists format_contracts (
  version int primary key,
  contract jsonb not null,
  source text not null check (source in ('default','email')),
  email_id uuid,
  created_at timestamptz not null default now()
);

create table if not exists emails (
  id uuid primary key default gen_random_uuid(),
  message_id text not null unique,
  imap_uid bigint,
  from_addr text,
  subject text,
  received_at timestamptz,
  auth_results text,                           -- stored topmost Authentication-Results header
  verified boolean not null default false,
  verify_reason text,
  body_text text,
  status text not null,                        -- ignored | applied | not_applied | parse_error | unsure
  parsed jsonb,
  outcome text,                                -- plain-language recorded outcome
  config_version int,
  ack_sent boolean not null default false,
  created_at timestamptz not null default now()
);

create table if not exists outbound_emails (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('report','ack')),
  dedupe_key text not null unique,             -- report:<date> | ack:<email id>
  to_addr text not null,
  subject text not null,
  body text not null,
  validation jsonb not null,
  status text not null,                        -- sent | blocked | failed | dry_run
  error text,
  sent_at timestamptz,
  created_at timestamptz not null default now()
);

-- ---------- observability ----------
create table if not exists llm_calls (
  id bigserial primary key,
  created_at timestamptz not null default now(),
  cost_date date not null,                     -- US trade date the spend counts against
  job text,
  purpose text not null,                       -- triage | thesis | email_parse | checker
  model text not null,
  prompt_version text not null,
  input_tokens int not null default 0,
  output_tokens int not null default 0,
  cost_usd numeric(12,6) not null default 0,
  ok boolean not null,
  error text
);
create index if not exists llm_calls_date_idx on llm_calls (cost_date);

create table if not exists trust_history (
  id bigserial primary key,
  created_at timestamptz not null default now(),
  entity_kind text not null check (entity_kind in ('source','event_type')),
  entity_id text not null,
  trade_id uuid references trades(id),
  before numeric not null,
  after numeric not null,
  n int not null,
  wins int not null,
  win boolean,
  excess_return_pct numeric,
  note text
);

create table if not exists events (
  id bigserial primary key,
  created_at timestamptz not null default now(),
  job text,
  run_key text,
  step text not null,
  level text not null default 'info',          -- info | warn | error | halt
  input_summary text,
  output text,
  reasoning text
);
create index if not exists events_created_idx on events (created_at desc);

create table if not exists job_runs (
  id uuid primary key default gen_random_uuid(),
  job text not null,
  run_key text not null unique,
  status job_status not null,
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  summary jsonb,
  error text
);
create index if not exists job_runs_job_idx on job_runs (job, started_at desc);

create table if not exists state (
  key text primary key,
  value jsonb not null,
  updated_at timestamptz not null default now()
);

-- ---------- RLS: deny all to anon/authenticated ----------
do $$ declare t text; begin
  foreach t in array array['sources','event_type_stats','news_items','ticker_stats','candidates','trades','orders','fills',
    'positions_snapshots','equity_snapshots','config_versions','format_contracts','emails','outbound_emails','llm_calls',
    'trust_history','events','job_runs','state'] loop
    execute format('alter table %I enable row level security', t);
  end loop;
end $$;

-- ---------- seeds ----------
insert into sources (id, name, kind, prior_trust, trust) values
  ('sec_edgar_8k', 'SEC EDGAR 8-K filings', 'filing', 0.80, 0.80),
  ('alpaca_news', 'Alpaca News (Benzinga)', 'aggregator', 0.60, 0.60),
  ('finnhub', 'Finnhub company news', 'aggregator', 0.55, 0.55),
  ('rss_prnewswire', 'PR Newswire public RSS', 'rss', 0.45, 0.45)
on conflict (id) do nothing;

insert into event_type_stats (event_type, prior_trust, trust) values
  ('earnings', 0.60, 0.60), ('guidance', 0.60, 0.60), ('m_and_a', 0.65, 0.65), ('fda_regulatory', 0.55, 0.55),
  ('contract_win', 0.50, 0.50), ('product', 0.45, 0.45), ('analyst_rating', 0.40, 0.40), ('buyback_dividend', 0.50, 0.50),
  ('management_change', 0.40, 0.40), ('legal', 0.40, 0.40), ('macro', 0.35, 0.35), ('financing', 0.35, 0.35), ('other', 0.30, 0.30)
on conflict (event_type) do nothing;
