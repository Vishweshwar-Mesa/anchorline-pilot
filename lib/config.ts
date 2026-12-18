import { z } from "zod";

/** Paper trading host. The only Alpaca trading host this code may ever call. */
export const ALPACA_PAPER_URL = "https://paper-api.alpaca.markets";
export const ALPACA_PAPER_HOST = "paper-api.alpaca.markets";
export const ALPACA_DATA_HOST = "data.alpaca.markets";

/** Runtime config: every trading condition lives here and can be changed by a verified email within HARD_CEILINGS. */
export interface PilotConfig {
  max_position_pct: number; // hard cap on any one position, % of equity
  cash_reserve_pct: number; // minimum cash kept, % of equity
  max_hold_days: number; // trading days, entry day = day 1
  min_score: number; // entry threshold (pace controller may lower to MIN_SCORE_FLOOR)
  max_new_entries_per_day: number;
  max_open_positions: number;
  stop_pct: number;
  take_profit_pct: number;
  min_materiality: number;
  min_price: number;
  min_adv_usd: number;
  max_preopen_move_pct: number;
  max_news_age_hours: number;
  sector_blocklist: string[];
  ticker_blocklist: string[];
  ticker_allowlist: string[]; // empty = all allowed
  source_blocklist: string[];
  halt_new_entries: boolean;
  flatten_all: boolean;
  end_pilot_early: boolean;
  triage_model: string;
  thesis_model: string;
  email_model: string;
  daily_llm_alert_usd: number;
  daily_llm_kill_usd: number;
  daily_loss_halt_pct: number;
  drawdown_halt_pct: number;
  required_completed_trades: number;
  max_llm_items_per_day: number;
  /** Most expensive (thesis) calls per trading day; highest triage score first. */
  max_thesis_per_day: number;
}

export const MIN_SCORE_FLOOR = 0.5;
export const PACE_STEP = 0.02;
export const STARTING_EQUITY = 100_000;

/** Model ceiling: only Haiku and Sonnet families are ever used (owner rule: nothing above Sonnet). */
export const ALLOWED_MODEL = /^claude-(haiku|sonnet)-[a-z0-9-]+$/;
export function isAllowedModel(id: string | null | undefined): boolean {
  return ALLOWED_MODEL.test(String(id ?? ""));
}
/** Gemini backup ceiling: Flash or Flash-Lite only (Pro and above are never called). */
export const ALLOWED_GEMINI_MODEL = /^gemini-[0-9.]+-flash(-lite)?(-preview)?$/; // text models only: no tts, image, live, pro
export function isAllowedGeminiModel(id: string | null | undefined): boolean {
  return ALLOWED_GEMINI_MODEL.test(String(id ?? ""));
}
/** Backup model for a Claude model: Haiku work -> GEMINI_FAST_MODEL, Sonnet work -> GEMINI_MODEL (both Flash class). */
export function geminiFor(claudeModel: string, env: NodeJS.ProcessEnv = process.env): string {
  const fast = env.GEMINI_FAST_MODEL && isAllowedGeminiModel(env.GEMINI_FAST_MODEL) ? env.GEMINI_FAST_MODEL : "gemini-3.5-flash-lite";
  const main = env.GEMINI_MODEL && isAllowedGeminiModel(env.GEMINI_MODEL) ? env.GEMINI_MODEL : "gemini-3.5-flash";
  return /haiku/.test(claudeModel) ? fast : main;
}

/** An env-supplied model id is used only if it is inside the ceiling; otherwise the default is used. */
export function capModel(id: string | null | undefined, fallback: string): string {
  return id && isAllowedModel(id) ? id : fallback;
}

/** Fields owned by the operator (cost and models): always taken from code/env, never from a stored config version. */
export const OPERATOR_FIELDS = ["triage_model", "thesis_model", "email_model", "daily_llm_alert_usd", "daily_llm_kill_usd", "max_llm_items_per_day", "max_thesis_per_day"] as const;

export function defaultConfig(env: NodeJS.ProcessEnv = process.env): PilotConfig {
  const num = (k: string, d: number) => {
    const v = Number(env[k]);
    return Number.isFinite(v) && env[k] !== undefined && env[k] !== "" ? v : d;
  };
  return {
    max_position_pct: 10,
    cash_reserve_pct: 15,
    max_hold_days: 3,
    min_score: 0.6,
    max_new_entries_per_day: 6,
    max_open_positions: 10,
    stop_pct: 4,
    take_profit_pct: 6,
    min_materiality: 0.5,
    min_price: 5,
    min_adv_usd: 15_000_000, // $15M+ a day: a $5-8k position stays under 0.06% of daily volume (widened 15 Dec for more names)
    max_preopen_move_pct: 6,
    max_news_age_hours: 30,
    sector_blocklist: [],
    ticker_blocklist: [],
    ticker_allowlist: [],
    source_blocklist: [],
    halt_new_entries: false,
    flatten_all: false,
    end_pilot_early: false,
    triage_model: capModel(env.TRIAGE_MODEL, "claude-haiku-5-5"),
    thesis_model: capModel(env.THESIS_MODEL, "claude-sonnet-5-5"),
    email_model: capModel(env.EMAIL_MODEL, "claude-sonnet-5-5"),
    daily_llm_alert_usd: num("DAILY_LLM_ALERT_USD", 1),
    daily_llm_kill_usd: num("DAILY_LLM_KILL_USD", 3),
    daily_loss_halt_pct: 2,
    drawdown_halt_pct: 5,
    required_completed_trades: 20,
    max_llm_items_per_day: 1000, // 16 Dec: a late-triggered 01:34 ET decide used 430 of 600 (was 400, then 600); ~$0.0004 a call, $3 kill unchanged
    max_thesis_per_day: 24, // full analyses a day: room for up to 10 entries after gate rejections
  };
}

/**
 * Keys a verified Karthik email may change, with HARD CEILINGS that no email can exceed.
 * Anything outside this schema is rejected as a whole (nothing applied).
 */
const ticker = z.string().regex(/^[A-Z]{1,5}(\.[A-Z])?$/, "ticker must be 1-5 capital letters");
export const ConfigPatchSchema = z
  .object({
    max_position_pct: z.number().gt(0).max(25),
    cash_reserve_pct: z.number().min(5).max(95),
    max_hold_days: z.number().int().min(1).max(5),
    min_score: z.number().min(MIN_SCORE_FLOOR).max(0.95),
    max_new_entries_per_day: z.number().int().min(0).max(10),
    stop_pct: z.number().min(1).max(15),
    take_profit_pct: z.number().min(1).max(30),
    sector_blocklist: z.array(z.string().min(2).max(40)).max(30),
    ticker_blocklist: z.array(ticker).max(100),
    ticker_allowlist: z.array(ticker).max(100),
    source_blocklist: z.array(z.string().min(2).max(40)).max(20),
    halt_new_entries: z.boolean(),
    flatten_all: z.boolean(),
    end_pilot_early: z.boolean(),
  })
  .partial()
  .strict();
export type ConfigPatch = z.infer<typeof ConfigPatchSchema>;

/** Phrases that request something the pilot may never do, whatever the email says. */
export const FORBIDDEN_REQUESTS = [
  "margin",
  "short",
  "option",
  "leverage",
  "live account",
  "live trading",
  "crypto",
] as const;

export interface PatchValidation {
  ok: boolean;
  patch?: ConfigPatch;
  errors: string[];
}

export function validatePatch(raw: unknown, knownSources: string[] = []): PatchValidation {
  const parsed = ConfigPatchSchema.safeParse(raw);
  if (!parsed.success) {
    return { ok: false, errors: parsed.error.issues.map((i) => `${i.path.join(".") || "patch"}: ${i.message}`) };
  }
  const errors: string[] = [];
  const p = parsed.data;
  if (p.source_blocklist && knownSources.length) {
    const unknown = p.source_blocklist.filter((s) => !knownSources.includes(s));
    if (unknown.length) errors.push(`source_blocklist: unknown source(s) ${unknown.join(", ")}`);
  }
  if (Object.keys(p).length === 0) errors.push("patch is empty");
  return errors.length ? { ok: false, errors } : { ok: true, patch: p, errors: [] };
}

export function applyPatch(cfg: PilotConfig, patch: ConfigPatch): PilotConfig {
  const next = { ...cfg, ...patch } as PilotConfig;
  if (patch.ticker_blocklist) next.ticker_blocklist = patch.ticker_blocklist.map((t) => t.toUpperCase());
  if (patch.ticker_allowlist) next.ticker_allowlist = patch.ticker_allowlist.map((t) => t.toUpperCase());
  if (patch.end_pilot_early) {
    next.halt_new_entries = true;
    next.flatten_all = true;
  }
  return next;
}

/** Position sizing band derived from the cap: 50% to 80% of the cap (default cap 10% -> 5% to 8%). */
export function sizingBand(cfg: PilotConfig) {
  return { minPct: cfg.max_position_pct * 0.5, maxPct: cfg.max_position_pct * 0.8, trimToPct: cfg.max_position_pct * 0.8 };
}

export interface Env {
  ALPACA_KEY_ID?: string;
  ALPACA_SECRET_KEY?: string;
  ALPACA_BASE_URL?: string;
  PILOT_START: string;
  PILOT_END: string;
  DRY_RUN: boolean;
  KARTHIK_EMAIL: string;
  FAMILY_SHARE_PCT: number;
  SEND_EMAIL_IN_DRY_RUN: boolean;
  DASHBOARD_URL?: string;
  /** US half days (13:00 ET close). No new buys: the same-day sell runs from 14:00 ET, after that close. */
  NO_ENTRY_DATES: string[];
}

export function readEnv(env: NodeJS.ProcessEnv = process.env): Env {
  const share = Number(env.FAMILY_SHARE_PCT);
  return {
    ALPACA_KEY_ID: env.ALPACA_KEY_ID,
    ALPACA_SECRET_KEY: env.ALPACA_SECRET_KEY,
    ALPACA_BASE_URL: env.ALPACA_BASE_URL,
    PILOT_START: env.PILOT_START || "2026-12-14",
    PILOT_END: env.PILOT_END || "2026-12-31",
    DRY_RUN: (env.DRY_RUN ?? "true").toLowerCase() !== "false",
    KARTHIK_EMAIL: (env.KARTHIK_EMAIL || "squad_1@pg27.mesaschool.co").toLowerCase(),
    FAMILY_SHARE_PCT: Number.isFinite(share) && share > 0 && share <= 100 ? share : 100 / 14,
    SEND_EMAIL_IN_DRY_RUN: (env.SEND_EMAIL_IN_DRY_RUN ?? "false").toLowerCase() === "true",
    DASHBOARD_URL: env.DASHBOARD_URL?.replace(/\/$/, ""),
    NO_ENTRY_DATES: (env.NO_ENTRY_DATES ?? "2026-11-27,2026-12-24").split(",").map((x) => x.trim()).filter(Boolean),
  };
}

/** US market holidays in and around the pilot, for dashboard day counts only (jobs use the broker's own calendar). */
export const US_MARKET_HOLIDAYS = ["2026-11-26", "2026-12-25", "2027-01-01"];

/** Orders are only ever sent when DRY_RUN is false AND the trade date is inside the pilot window. */
export function isDryRun(env: Env, tradeDate: string): boolean {
  if (env.DRY_RUN) return true;
  return tradeDate < env.PILOT_START || tradeDate > env.PILOT_END;
}
