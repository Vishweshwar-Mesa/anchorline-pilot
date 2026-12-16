import { Broker } from "../broker/types";
import { Env, PilotConfig, defaultConfig, OPERATOR_FIELDS } from "../config";
import { FormatContract, defaultContract } from "../email/format";
import { Mailer } from "../email/transport";
import { LlmProvider, MeteredLlm } from "../llm/client";
import { FinnhubFetcher } from "../news/sources";
import { NewsFetcher } from "../news/types";
import { Row, Store, UniqueViolation } from "../store/types";
import { TradingCalendar, etDate, etMinutes } from "../time";

export interface JobContext {
  store: Store;
  broker: Broker | null; // null if keys missing -> trading jobs fail loudly
  brokerError?: string;
  llm: LlmProvider | null;
  mailer: Mailer | null;
  mailerError?: string;
  fetchers: NewsFetcher[];
  fetcherErrors: { source_id: string; error: string }[];
  finnhub: FinnhubFetcher | null;
  secUserAgent?: string;
  env: Env;
  now: () => Date;
  /** Time budget per invocation (ms). Chunked jobs stop and report done=false when it runs out. */
  budgetMs: number;
}

export interface JobResult {
  job: string;
  run_key: string;
  status: "ok" | "skipped" | "partial" | "failed";
  done: boolean;
  summary: Record<string, unknown>;
  error?: string;
}

// ---------------- events ----------------
export async function logEvent(ctx: JobContext, e: { job: string; run_key?: string; step: string; level?: "info" | "warn" | "error" | "halt"; input_summary?: string; output?: string; reasoning?: string }) {
  try {
    await ctx.store.insert("events", { created_at: ctx.now().toISOString(), ...e, level: e.level ?? "info", output: redact(e.output), input_summary: redact(e.input_summary), reasoning: redact(e.reasoning) });
  } catch {
    /* logging must never break a job */
  }
}

/** Remove anything that looks like a credential before it is stored or shown. */
export function redact(s: string | undefined): string | undefined {
  if (!s) return s;
  let out = s
    .replace(/sk-ant-[A-Za-z0-9_-]+/g, "[redacted]")
    .replace(/AIza[0-9A-Za-z_-]{30,}/g, "[redacted]")
    .replace(/\bAQ\.[0-9A-Za-z_.-]{30,}/g, "[redacted]")
    .replace(/\b(PK|AK)[A-Z0-9]{16,}\b/g, "[redacted]")
    .replace(/eyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_.-]+/g, "[redacted]")
    .replace(/token=[A-Za-z0-9]+/g, "token=[redacted]");
  for (const k of ["ALPACA_SECRET_KEY", "ALPACA_KEY_ID", "ANTHROPIC_API_KEY", "FINNHUB_API_KEY", "GMAIL_APP_PASSWORD", "CRON_SECRET", "DATABASE_URL"]) {
    const v = process.env[k];
    if (v && v.length >= 8) out = out.split(v).join("[redacted]");
  }
  return out.slice(0, 4000);
}

// ---------------- config ----------------
export async function ensureSeeded(ctx: JobContext) {
  const v = await ctx.store.select("config_versions", { order: { col: "version", asc: false }, limit: 1 });
  if (!v.length) await ctx.store.insertIgnore("config_versions", { version: 1, config: defaultConfig(), patch: null, before: null, source: "default", applied_by: "system", note: "initial defaults from the brief" }, "version");
  const f = await ctx.store.select("format_contracts", { order: { col: "version", asc: false }, limit: 1 });
  if (!f.length) await ctx.store.insertIgnore("format_contracts", { version: 1, contract: defaultContract(ctx.env.KARTHIK_EMAIL), source: "default" }, "version");
}

export async function loadConfig(ctx: JobContext): Promise<{ cfg: PilotConfig; version: number }> {
  await ensureSeeded(ctx);
  const [row] = await ctx.store.select("config_versions", { order: { col: "version", asc: false }, limit: 1 });
  // merge onto defaults so new keys added in code always have a value; model ids and kill thresholds come from env/config
  const base = defaultConfig();
  const cfg = { ...base, ...(row.config as PilotConfig) } as PilotConfig;
  for (const k of OPERATOR_FIELDS) (cfg as any)[k] = (base as any)[k]; // cost and model limits: code/env always win
  return { cfg, version: Number(row.version) };
}

export async function loadContract(ctx: JobContext): Promise<{ contract: FormatContract; version: number }> {
  await ensureSeeded(ctx);
  const [row] = await ctx.store.select("format_contracts", { order: { col: "version", asc: false }, limit: 1 });
  return { contract: row.contract as FormatContract, version: Number(row.version) };
}

// ---------------- calendar ----------------
export async function loadCalendar(ctx: JobContext): Promise<TradingCalendar> {
  const cached = await ctx.store.getState<{ days: string[]; at: string }>("calendar");
  if (cached && Date.now() - new Date(cached.at).getTime() < 12 * 3_600_000 && cached.days.length) return new TradingCalendar(cached.days);
  if (!ctx.broker) throw new Error(`broker unavailable: ${ctx.brokerError ?? "no keys"}`);
  const days = await ctx.broker.calendar("2026-11-01", "2027-01-31");
  await ctx.store.setState("calendar", { days, at: new Date().toISOString() });
  return new TradingCalendar(days);
}

export function tradeDate(ctx: JobContext): string {
  return etDate(ctx.now());
}

// ---------------- time windows ----------------
/**
 * Each job only runs inside its New York time window. GitHub delivered 15 Dec's scheduled runs ~17 hours late
 * (16 Dec 01:00-02:30 ET), which ran decide and sent the report in the middle of the night and used up the
 * day's run keys. A run outside its window is logged and skipped WITHOUT writing a run key, so the proper run still happens.
 */
export const JOB_WINDOWS_ET: Record<string, { from: number; to: number }> = {
  decide: { from: 7 * 60, to: 9 * 60 + 30 },
  report: { from: 1 * 60 + 30, to: 9 * 60 + 30 },
  "after-open": { from: 9 * 60 + 35, to: 16 * 60 },
  settle: { from: 16 * 60, to: 24 * 60 },
};
export async function outsideWindow(ctx: JobContext, job: string): Promise<JobResult | null> {
  const w = JOB_WINDOWS_ET[job];
  if (!w) return null;
  const m = etMinutes(ctx.now());
  if (m >= w.from && m < w.to) return null;
  const hm = (x: number) => `${String(Math.floor(x / 60) % 24).padStart(2, "0")}:${String(x % 60).padStart(2, "0")}`;
  const reason = `outside its window (${hm(w.from)}-${hm(w.to)} ET, now ${hm(m)} ET): late or early trigger ignored, nothing done`;
  await logEvent(ctx, { job, step: "outside_window", output: reason, level: "warn" });
  return { job, run_key: `${job}:outside-window`, status: "skipped", done: true, summary: { reason } };
}

// ---------------- idempotent run wrapper ----------------
const STALE_MS = 10 * 60_000;

/**
 * Runs `fn` at most once per run_key to completion. A duplicate trigger while running is skipped;
 * a finished run is skipped; a failed, partial or stale run is resumed (fn must itself be idempotent).
 */
export async function runOnce(ctx: JobContext, job: string, runKey: string, fn: (rk: string) => Promise<{ done: boolean; summary: Record<string, unknown> }>, opts: { force?: boolean } = {}): Promise<JobResult> {
  const s = ctx.store;
  const inserted = await s.insertIgnore("job_runs", { job, run_key: runKey, status: "running", started_at: ctx.now().toISOString() }, "run_key");
  if (!inserted.length) {
    const [row] = await s.select("job_runs", { eq: { run_key: runKey } });
    const age = ctx.now().getTime() - new Date(row.started_at).getTime();
    if (!opts.force && (row.status === "ok" || row.status === "skipped")) return { job, run_key: runKey, status: "skipped", done: true, summary: { reason: "already completed", previous: row.summary } };
    if (row.status === "running" && age < STALE_MS) return { job, run_key: runKey, status: "skipped", done: false, summary: { reason: "another run is in progress" } };
    // Conditional reclaim: only the caller that still sees the same row wins; a second concurrent caller updates nothing.
    const won = await s.update("job_runs", { run_key: runKey, status: row.status, started_at: row.started_at }, { status: "running", started_at: ctx.now().toISOString(), error: null });
    if (!won.length) return { job, run_key: runKey, status: "skipped", done: false, summary: { reason: "another run is in progress" } };
  }
  try {
    const r = await fn(runKey);
    const status = r.done ? "ok" : "partial";
    await s.update("job_runs", { run_key: runKey }, { status, finished_at: ctx.now().toISOString(), summary: r.summary });
    return { job, run_key: runKey, status, done: r.done, summary: r.summary };
  } catch (e: any) {
    const msg = redact(String(e?.message ?? e)) ?? "error";
    await s.update("job_runs", { run_key: runKey }, { status: "failed", finished_at: ctx.now().toISOString(), error: msg });
    await logEvent(ctx, { job, run_key: runKey, step: "job_failed", level: "error", output: msg });
    return { job, run_key: runKey, status: "failed", done: true, summary: {}, error: msg };
  }
}

export async function markSkipped(ctx: JobContext, job: string, runKey: string, reason: string): Promise<JobResult> {
  await ctx.store.insertIgnore("job_runs", { job, run_key: runKey, status: "skipped", started_at: ctx.now().toISOString(), finished_at: ctx.now().toISOString(), summary: { reason } }, "run_key");
  return { job, run_key: runKey, status: "skipped", done: true, summary: { reason } };
}

export function metered(ctx: JobContext, job: string, cfg: PilotConfig, costDate: string): MeteredLlm | null {
  return ctx.llm ? new MeteredLlm(ctx.llm, ctx.store, { job, costDate, killUsd: cfg.daily_llm_kill_usd }) : null;
}

export async function llmSpend(ctx: JobContext, date: string): Promise<number> {
  const rows = await ctx.store.select("llm_calls", { eq: { cost_date: date } });
  return rows.reduce((a: number, r: Row) => a + Number(r.cost_usd || 0), 0);
}

export function isUnique(e: unknown) {
  return e instanceof UniqueViolation;
}

export function timeLeft(ctx: JobContext, startedAt: number) {
  return ctx.budgetMs - (Date.now() - startedAt);
}
