import { OPERATOR_FIELDS, STARTING_EQUITY, US_MARKET_HOLIDAYS, defaultConfig, readEnv, PilotConfig } from "../config";
import { PostgresStore } from "../store/postgres";
import { Row, Store } from "../store/types";
import { category } from "../jobs/report";
import { FAMILIES, FAMILY_CAPACITY, FAMILY_SHARE_PCT, familyById } from "./families";

/**
 * Dashboard reads. Server-only (service role). Every number shown comes from a table in
 * db/migrations/0001_init.sql; anything unknown is null and the page shows "-" with a reason.
 */

export type Loaded<T> = { ok: true; data: T; loadedAt: string } | { ok: false; error: string; loadedAt: string };

export const JOB_NAMES = ["mail-poll", "ingest", "decide", "report", "after-open", "final-flatten", "settle"];
const STALE_HOURS = 36;

export function store(): Store {
  return PostgresStore.fromEnv();
}

export function errMsg(e: unknown): string {
  const m = String((e as any)?.message ?? e);
  if (/DATABASE_URL/.test(m)) return "database not configured";
  // public page: never show a connection string, host name or address
  return m
    .replace(/postgres(ql)?:\/\/\S+/gi, "[database]")
    .replace(/https?:\/\/\S+/g, "[url]")
    .replace(/\b[a-z0-9-]+(\.[a-z0-9-]+)*\.(neon\.tech|aws\.neon\.tech|vercel-storage\.com|amazonaws\.com)\b/gi, "[database host]")
    .replace(/\b\d{1,3}(\.\d{1,3}){3}(:\d+)?\b/g, "[address]")
    .slice(0, 160);
}

export async function load<T>(fn: (s: Store) => Promise<T>): Promise<Loaded<T>> {
  const loadedAt = new Date().toISOString();
  try {
    return { ok: true, data: await fn(store()), loadedAt };
  } catch (e) {
    return { ok: false, error: errMsg(e), loadedAt };
  }
}

export const n = (v: unknown): number | null => (v === null || v === undefined || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));

// ---------------------------------------------------------------- shared portfolio summary
export interface EquityPoint {
  t: string;
  date: string;
  label: string;
  equity: number;
  spy: number | null;
  portfolioPct: number;
  spyPct: number | null;
}

export interface Summary {
  equity: number | null;
  cash: number | null;
  cashPct: number | null;
  returnPct: number | null;
  spyReturnPct: number | null;
  vsSpyPct: number | null;
  asOf: string | null;
  completed: number;
  required: number;
  openCount: number;
  winRate: number | null;
  wins: number;
  curve: EquityPoint[];
  lastUpdated: string | null;
  /** US trading days left in the pilot, today included until the 16:00 ET close. */
  daysLeft: number;
  pilotEnd: string;
}

/** Weekdays from today (ET; today counts until the 16:00 ET close) to the pilot end, inclusive. */
export function tradingDaysLeft(end: string, now = new Date()): number {
  const et = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hour12: false }).formatToParts(now);
  const get = (t: string) => et.find((p) => p.type === t)?.value ?? "";
  const today = `${get("year")}-${get("month")}-${get("day")}`;
  const afterClose = Number(get("hour")) >= 16;
  let c = 0;
  for (let t = Date.parse(`${today}T12:00:00Z`); t <= Date.parse(`${end}T12:00:00Z`); t += 86_400_000) {
    const d = new Date(t);
    if (d.getUTCDay() === 0 || d.getUTCDay() === 6 || US_MARKET_HOLIDAYS.includes(d.toISOString().slice(0, 10))) continue;
    if (afterClose && d.toISOString().slice(0, 10) === today) continue;
    c++;
  }
  return c;
}

/** Any timestamp value (Date or string) as an ISO string; "" when unparseable. */
export function toIso(v: unknown): string {
  if (v == null) return "";
  const d = v instanceof Date ? v : new Date(String(v));
  return isNaN(d.getTime()) ? String(v) : d.toISOString();
}

export async function summary(s: Store, cfg: PilotConfig): Promise<Summary> {
  const snaps = await s.select("equity_snapshots", { order: { col: "taken_at", asc: true }, limit: 2000 });
  const base = snaps.find((x) => x.label === "baseline");
  const baseSpy = n(base?.spy_price);
  const real = snaps.filter((x) => x.label !== "baseline");
  const last = real[real.length - 1];
  const equity = n(last?.equity);
  const cash = n(last?.cash);
  const lastSpy = n(last?.spy_price);
  const returnPct = equity == null ? null : ((equity - STARTING_EQUITY) / STARTING_EQUITY) * 100;
  const spyReturnPct = lastSpy != null && baseSpy ? ((lastSpy - baseSpy) / baseSpy) * 100 : null;
  const curvePoints = [...(base ? [base] : []), ...real];
  // The baseline is the close of the US day before the pilot. Its row can be written after the first real
  // snapshot, so plot it at that close (16:00 ET = 21:00 UTC in December) and order the curve by time.
  const xOf = (x: Row) => (x.label === "baseline" && /^\d{4}-\d{2}-\d{2}$/.test(String(x.trade_date)) ? `${x.trade_date}T21:00:00.000Z` : toIso(x.taken_at));
  const curve: EquityPoint[] = curvePoints.map((x) => {
    const eq = Number(x.equity);
    const sp = n(x.spy_price);
    return {
      t: xOf(x),
      date: x.trade_date,
      label: x.label,
      equity: eq,
      spy: sp,
      portfolioPct: ((eq - STARTING_EQUITY) / STARTING_EQUITY) * 100,
      spyPct: sp != null && baseSpy ? ((sp - baseSpy) / baseSpy) * 100 : null,
    };
  }).sort((a, b) => a.t.localeCompare(b.t));
  // completed = bought and sold, with the sell filled
  const closed = (await s.select("trades", { eq: { status: "closed", dry_run: false }, limit: 2000 })).filter((t) => t.exit_filled_at);
  const withEx = closed.filter((t) => n(t.excess_return_pct) != null);
  const wins = withEx.filter((t) => Number(t.excess_return_pct) > 0).length;
  const open = await s.select("trades", { in: { col: "status", values: ["entry_submitted", "open", "exit_submitted"] }, limit: 500 });
  const runs = await s.select("job_runs", { order: { col: "started_at", asc: false }, limit: 1 });
  return {
    equity,
    cash,
    cashPct: equity && cash != null ? (cash / equity) * 100 : null,
    returnPct,
    spyReturnPct,
    vsSpyPct: returnPct != null && spyReturnPct != null ? returnPct - spyReturnPct : null,
    asOf: last?.taken_at ?? null,
    completed: closed.length,
    required: cfg.required_completed_trades,
    openCount: open.filter((t) => !t.dry_run).length,
    winRate: withEx.length ? (wins / withEx.length) * 100 : null,
    wins,
    curve,
    lastUpdated: [last?.taken_at, runs[0]?.finished_at ?? runs[0]?.started_at].filter(Boolean).map(toIso).sort().pop() ?? null,
    daysLeft: tradingDaysLeft(readEnv().PILOT_END),
    pilotEnd: readEnv().PILOT_END,
  };
}

export async function latestConfig(s: Store): Promise<{ cfg: PilotConfig; version: number | null }> {
  const [row] = await s.select("config_versions", { order: { col: "version", asc: false }, limit: 1 });
  const base = defaultConfig();
  const cfg: PilotConfig = { ...base, ...((row?.config as PilotConfig) ?? {}) };
  for (const k of OPERATOR_FIELDS) (cfg as any)[k] = (base as any)[k]; // same rule as the jobs: cost and model limits come from code/env
  return { cfg, version: row ? Number(row.version) : null };
}

/**
 * Holdings at the latest account snapshot. A snapshot with no positions writes no rows, so the newest
 * positions rows can be from an older snapshot (stocks since sold). If those rows are older than the latest
 * equity snapshot (2 minutes of slack: both are written by the same job), nothing is held now.
 */
export async function latestPositions(s: Store) {
  const recent = await s.select("positions_snapshots", { order: { col: "taken_at", asc: false }, limit: 200 });
  const [eq] = (await s.select("equity_snapshots", { order: { col: "taken_at", asc: false }, limit: 5 })).filter((x) => x.label !== "baseline");
  const eqAt = eq ? new Date(eq.taken_at).getTime() : null;
  if (!recent.length) return { takenAt: (eq?.taken_at ?? null) as string | null, rows: [] as Row[] };
  const takenAt = recent[0].taken_at;
  if (eqAt != null && new Date(takenAt).getTime() < eqAt - 120_000) return { takenAt: eq.taken_at as string, rows: [] as Row[] };
  return { takenAt, rows: recent.filter((r) => r.taken_at === takenAt).sort((a, b) => Number(b.market_value) - Number(a.market_value)) };
}

/** Number of families and one family's equal share (lib/dashboard/families.ts is the only source). */
export function familyShare(): { count: number; sharePct: number; capacity: number } {
  return { count: FAMILIES.length, sharePct: FAMILY_SHARE_PCT, capacity: FAMILY_CAPACITY };
}

/** Model families for cost charts (three chart slots). Claude was primary until 15 Dec 20:40 IST, backup after. */
export const COST_FAMILIES = ["Gemini Flash-Lite", "Gemini Flash", "Claude Haiku and Sonnet"] as const;
/** Model family label for cost charts. */
export function costFamily(m: string): string {
  return /gemini.*lite/.test(m) ? COST_FAMILIES[0] : /gemini/.test(m) ? COST_FAMILIES[1] : /haiku|sonnet|claude/.test(m) ? COST_FAMILIES[2] : "Other";
}

/** Sidebar footer: when the pilot database last changed. Never throws. */
export async function loadShell(): Promise<{ lastUpdated: string | null; ok: boolean }> {
  try {
    const s = store();
    const [snap] = await s.select("equity_snapshots", { order: { col: "taken_at", asc: false }, limit: 1 });
    const [run] = await s.select("job_runs", { order: { col: "started_at", asc: false }, limit: 1 });
    const t = [snap?.taken_at, run?.finished_at ?? run?.started_at].filter(Boolean).map(toIso).sort().pop() ?? null;
    return { lastUpdated: t, ok: true };
  } catch {
    return { lastUpdated: null, ok: false };
  }
}

// ---------------------------------------------------------------- health
export interface JobHealth {
  job: string;
  last_status: string | null;
  last_run: string | null;
  last_ok: string | null;
  error: string | null;
  stale: boolean;
}
export interface Health {
  ok: boolean;
  checked_at: string;
  db: "ok" | "error";
  jobs: JobHealth[];
  note: string;
}

function jobHealth(runs: Row[], now: number): JobHealth[] {
  return JOB_NAMES.map((job) => {
    const mine = runs.filter((r) => r.job === job);
    const last = mine[0];
    const lastOk = mine.find((r) => r.status === "ok" || r.status === "skipped");
    const okAge = lastOk ? (now - new Date(lastOk.finished_at ?? lastOk.started_at).getTime()) / 3_600_000 : Infinity;
    return {
      job,
      last_status: last?.status ?? null,
      last_run: last?.started_at ?? null,
      last_ok: lastOk ? lastOk.finished_at ?? lastOk.started_at : null,
      error: last?.status === "failed" ? String(last.error ?? "failed").slice(0, 200) : null,
      stale: okAge > STALE_HOURS,
    };
  });
}

export async function loadHealth(): Promise<Health> {
  const checked_at = new Date().toISOString();
  try {
    const s = store();
    const runs = await s.select("job_runs", { order: { col: "started_at", asc: false }, limit: 500 });
    const now = Date.now();
    const jobs = jobHealth(runs, now);
    const recentFail = runs.some((r) => r.status === "failed" && now - new Date(r.started_at).getTime() < STALE_HOURS * 3_600_000 && !runs.some((x) => x.job === r.job && x.status === "ok" && x.started_at > r.started_at));
    const decide = jobs.find((j) => j.job === "decide")!;
    const problems: string[] = [];
    if (recentFail) problems.push("a job failed in the last 36 hours and has not succeeded since");
    if (decide.stale) problems.push("no successful decide run in the last 36 hours");
    return { ok: problems.length === 0, checked_at, db: "ok", jobs, note: problems.length ? problems.join("; ") : "all jobs fresh" };
  } catch (e) {
    return { ok: false, checked_at, db: "error", jobs: JOB_NAMES.map((job) => ({ job, last_status: null, last_run: null, last_ok: null, error: null, stale: true })), note: `could not load: ${errMsg(e)}` };
  }
}

// ---------------------------------------------------------------- Karthik
export interface CostDay {
  date: string;
  model: string;
  calls: number;
  inTok: number;
  outTok: number;
  cost: number;
}

export async function loadKarthik() {
  return load(async (s) => {
    const { cfg, version } = await latestConfig(s);
    const sum = await summary(s, cfg);
    const positions = await latestPositions(s);
    const trades = await s.select("trades", { order: { col: "created_at", asc: false }, limit: 500 });
    const tradeIds = trades.map((t) => t.id);
    const orders = tradeIds.length ? await s.select("orders", { in: { col: "trade_id", values: tradeIds }, limit: 3000 }) : [];
    const fills = tradeIds.length ? await s.select("fills", { in: { col: "trade_id", values: tradeIds }, limit: 3000 }) : [];
    const latestCand = await s.select("candidates", { order: { col: "trade_date", asc: false }, limit: 1 });
    const candDate: string | null = latestCand[0]?.trade_date ?? null;
    const cands = candDate ? await s.select("candidates", { eq: { trade_date: candDate }, limit: 5000 }) : [];
    const rejected = cands
      .filter((c) => ["rejected", "prefilter_rejected", "unsure", "error"].includes(c.status))
      .sort((a, b) => (n(b.score) ?? -1) - (n(a.score) ?? -1))
      .slice(0, 200);
    const newsIds = [...new Set(rejected.map((c) => c.news_item_id))];
    const news = newsIds.length ? await s.select("news_items", { in: { col: "id", values: newsIds }, limit: 1000 }) : [];
    const newsById = new Map(news.map((x) => [x.id, x]));
    const sources = await s.select("sources", { order: { col: "trust", asc: false } });
    const events = await s.select("event_type_stats", { order: { col: "trust", asc: false } });
    const trustHistory = await s.select("trust_history", { order: { col: "created_at", asc: true }, limit: 2000 });
    const calls = await s.select("llm_calls", { order: { col: "created_at", asc: false }, limit: 20000 });
    const costMap = new Map<string, CostDay>();
    for (const c of calls) {
      const k = `${c.cost_date}|${c.model}`;
      const cur = costMap.get(k) ?? { date: c.cost_date, model: c.model, calls: 0, inTok: 0, outTok: 0, cost: 0 };
      cur.calls++;
      cur.inTok += Number(c.input_tokens || 0);
      cur.outTok += Number(c.output_tokens || 0);
      cur.cost += Number(c.cost_usd || 0);
      costMap.set(k, cur);
    }
    const costDays = [...costMap.values()].sort((a, b) => (a.date === b.date ? a.model.localeCompare(b.model) : b.date.localeCompare(a.date)));
    const today = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
    const latestCostDate = costDays[0]?.date ?? null;
    const spendToday = costDays.filter((c) => c.date === today).reduce((a, c) => a + c.cost, 0);
    // public page: the address that applied a change is masked like every other address
    const configs = (await s.select("config_versions", { order: { col: "version", asc: false }, limit: 100 })).map((c) => ({ ...c, applied_by: maskEmails(c.applied_by), config: undefined }));
    const contracts = await s.select("format_contracts", { order: { col: "version", asc: false }, limit: 50 });
    const emails = (await s.select("emails", { order: { col: "created_at", asc: false }, limit: 200 })).map((e) => ({
      id: e.id,
      // Public page: an unverified email's sender and subject are third-party personal data. Only the sender's
      // domain is shown and any address in the reason is masked. The full text stays in the DB and in Karthik's report.
      from_addr: maskSender(e.from_addr),
      subject: e.verified ? e.subject : "(hidden on the public page)",
      received_at: e.received_at,
      verified: !!e.verified,
      verify_reason: maskEmails(e.verify_reason),
      status: e.status,
      outcome: maskEmails(e.outcome),
      config_version: e.config_version,
      ack_sent: !!e.ack_sent,
    }));
    const outbound = (await s.select("outbound_emails", { order: { col: "created_at", asc: false }, limit: 100 })).map((o) => ({
      id: o.id,
      kind: o.kind,
      subject: o.subject,
      status: o.status,
      error: o.error ? "sending failed (details in the database, not shown on the public page)" : null,
      sent_at: o.sent_at,
      created_at: o.created_at,
      errors: [...(o.validation?.first?.errors ?? [])] as string[],
      fixed: !!o.validation?.fixed,
    }));
    const runs = await s.select("job_runs", { order: { col: "started_at", asc: false }, limit: 500 });
    const loopHealth = await s.getState<{ status: string; detail: string }>("loop_health");
    const breaches = (await s.getState<{ date?: string; breaches?: string[]; warnings?: string[]; at?: string }>("reconciler_breaches")) ?? null;
    // ---- visual-data additions (all from stored rows; nothing estimated)
    const decideState = candDate ? await s.getState<any>(`decide_state:${candDate}`) : null;
    const ds = decideState?.summary ?? {};
    const live = trades.filter((t) => !t.dry_run);
    const dayTrades = live.filter((t) => t.entry_date === candDate || String(t.created_at ?? "").slice(0, 10) === candDate);
    const funnel = candDate
      ? [
          { stage: "News items read", value: n(ds.candidates?.items) },
          { stage: "Linked to a US stock", value: n(ds.candidates?.candidates) ?? cands.length },
          { stage: "Passed the market screen", value: cands.filter((c) => c.status !== "prefilter_rejected").length },
          { stage: "Scored by the model", value: n(ds.triage?.scored) },
          { stage: "Full analysis (second model)", value: n(ds.thesis?.scored) },
          { stage: "Passed every rule", value: cands.filter((c) => c.status === "accepted").length },
          { stage: "Bought (filled)", value: dayTrades.filter((t) => t.entry_filled_at).length },
        ]
      : [];
    const reasonCounts = new Map<string, number>();
    for (const c of cands) if (["rejected", "prefilter_rejected", "unsure", "error"].includes(c.status)) {
      const k = category(c.reject_reason ?? (c.status === "unsure" ? "unsure" : null));
      reasonCounts.set(k, (reasonCounts.get(k) ?? 0) + 1);
    }
    const reasons = [...reasonCounts.entries()].map(([label, count]) => ({ label, count })).sort((a, b) => b.count - a.count);
    const family = costFamily;
    const costByDay = new Map<string, Record<string, number>>();
    for (const c of costDays) {
      const row = costByDay.get(c.date) ?? {};
      row[family(c.model)] = (row[family(c.model)] ?? 0) + c.cost;
      costByDay.set(c.date, row);
    }
    const costSeries = [...costByDay.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([date, v]) => ({ date, ...v })) as ({ date: string } & Record<string, number>)[];
    const totalCost = costDays.reduce((a, c) => a + c.cost, 0);
    const totalCalls = costDays.reduce((a, c) => a + c.calls, 0);
    const placed = live.filter((t) => !["planned"].includes(t.status)).length;
    const costStats = { totalCost, totalCalls, costPerCall: totalCalls ? totalCost / totalCalls : null, costPerTrade: placed ? totalCost / placed : null, placed, days: costByDay.size };
    const dayOf = (v: unknown) => { const t = new Date(v as string); return isNaN(t.getTime()) ? String(v).slice(0, 10) : t.toISOString().slice(0, 10); };
    const jobDays = [...new Set(runs.map((r) => dayOf(r.started_at)))].sort().slice(-7);
    const jobGrid = JOB_NAMES.map((job) => ({
      job,
      days: jobDays.map((day) => {
        const mine = runs.filter((r) => r.job === job && dayOf(r.started_at) === day);
        const status = mine.some((r) => r.status === "failed") && !mine.some((r) => r.status === "ok") ? "failed" : mine.some((r) => r.status === "ok") ? "ok" : mine.some((r) => r.status === "partial" || r.status === "running") ? "partial" : mine.length ? String(mine[0].status) : "none";
        return { day, status, runs: mine.length };
      }),
    }));
    // per-source results: every live trade from the source, completed ones, wins vs SPY, average return, trust
    const sourceResults = sources.map((src) => {
      const mine = live.filter((t) => t.source_id === src.id && t.status !== "planned");
      const done = mine.filter((t) => t.status === "closed" && n(t.return_pct) != null);
      const winsN = done.filter((t) => (n(t.excess_return_pct) ?? -1) > 0).length;
      return {
        id: String(src.id),
        name: String(src.name),
        trades: mine.length,
        notFilled: mine.filter((t) => ["not_filled", "rejected", "cancelled"].includes(t.status)).length,
        completed: done.length,
        winRate: done.length ? (winsN / done.length) * 100 : null,
        avgReturn: done.length ? done.reduce((a, t) => a + Number(t.return_pct), 0) / done.length : null,
        prior: Number(src.prior_trust),
        trust: Number(src.trust),
        blocked: cfg.source_blocklist.includes(String(src.id)),
        fetch: src.last_fetch_status ?? null,
      };
    });
    const halts: string[] = [];
    if (cfg.halt_new_entries) halts.push("New entries halted by Karthik's condition");
    if (cfg.flatten_all) halts.push("Flatten all: every position is being sold");
    if (cfg.end_pilot_early) halts.push("Pilot ended early by Karthik's condition");
    for (const b of breaches?.breaches ?? []) halts.push(`Reconciler breach: ${b}`);
    return {
      cfg,
      version,
      summary: sum,
      positions,
      trades: trades.map((t): Row => ({
        ...t,
        orders: orders.filter((o) => o.trade_id === t.id).sort((a, b) => String(a.submitted_at ?? a.updated_at).localeCompare(String(b.submitted_at ?? b.updated_at))),
        fills: fills.filter((f) => f.trade_id === t.id).sort((a, b) => String(a.filled_at).localeCompare(String(b.filled_at))),
      })),
      candDate,
      candTotal: cands.length,
      candAccepted: cands.filter((c) => c.status === "accepted").length,
      rejected: rejected.map((c): Row => ({ ...c, headline: newsById.get(c.news_item_id)?.headline ?? null, url: newsById.get(c.news_item_id)?.url ?? null })),
      sources,
      events,
      trustHistory,
      costDays,
      latestCostDate,
      spendToday,
      today,
      configs,
      contracts,
      emails,
      outbound,
      jobs: jobHealth(runs, Date.now()),
      funnel,
      reasons,
      costSeries,
      costStats,
      jobDays,
      jobGrid,
      loopHealth: loopHealth ?? null,
      breaches,
      halts,
      sourceResults,
    };
  });
}
export type KarthikData = Extract<Awaited<ReturnType<typeof loadKarthik>>, { ok: true }>["data"];

// ---------------------------------------------------------------- Families
/** One line per trade in plain words, written from the stored outcome (never from intent). */
export function tradeLine(t: Row): { text: string; kind: "good" | "bad" | "pending" | "neutral" } {
  const st = String(t.status);
  const why = t.headline ? `news: "${t.headline}"` : "a news event";
  if (st === "closed") {
    const pnl = n(t.pnl_usd);
    return { text: `Bought and sold ${t.ticker} because of ${why}. Result ${pnl == null ? "not recorded" : `${pnl >= 0 ? "+" : "-"}$${Math.abs(pnl).toFixed(2)}`}.`, kind: pnl == null ? "neutral" : pnl >= 0 ? "good" : "bad" };
  }
  if (st === "not_filled") return { text: `Tried to buy ${t.ticker} because of ${why}. NOT bought: the order was not filled, so nothing was held.`, kind: "bad" };
  if (st === "rejected") return { text: `Tried to buy ${t.ticker} because of ${why}. NOT bought: the broker refused the order.`, kind: "bad" };
  if (st === "cancelled") return { text: `Planned to buy ${t.ticker} because of ${why}. Cancelled before it filled.`, kind: "bad" };
  if (st === "open") return { text: `Holding ${t.ticker}, bought because of ${why}. Sell planned ${t.planned_exit_date}.`, kind: "pending" };
  if (st === "entry_submitted") return { text: `Buy of ${t.ticker} queued because of ${why}. Not filled yet.`, kind: "pending" };
  if (st === "exit_submitted") return { text: `Selling ${t.ticker}. Sell order queued, not filled yet.`, kind: "pending" };
  return { text: `${t.ticker}: ${st}.`, kind: "neutral" };
}

export async function loadFamily(id: string) {
  return load(async (s) => {
    const fam = familyById(id);
    if (!fam) throw new Error("unknown family");
    const { cfg } = await latestConfig(s);
    const share = FAMILY_SHARE_PCT / 100;
    const sum = await summary(s, cfg);
    const positions = await latestPositions(s);
    const trades = (await s.select("trades", { eq: { dry_run: false }, order: { col: "created_at", asc: false }, limit: 200 })).filter((t) => t.status !== "planned");
    return {
      family: fam,
      familyCount: FAMILIES.length,
      capacity: FAMILY_CAPACITY,
      sharePct: FAMILY_SHARE_PCT,
      value: sum.equity == null ? null : sum.equity * share,
      startValue: STARTING_EQUITY * share,
      returnPct: sum.returnPct,
      spyReturnPct: sum.spyReturnPct,
      asOf: sum.asOf,
      holdings: positions.rows.map((p) => ({ ticker: String(p.ticker), value: Number(p.market_value) * share, qty: Number(p.qty) * share })),
      cash: sum.cash == null ? null : sum.cash * share,
      positionsAt: positions.takenAt,
      trades: trades.slice(0, 40).map((t) => {
        const qty = n(t.qty) ?? n(t.target_qty);
        const fq = qty == null ? null : qty * share;
        const pnl = n(t.pnl_usd);
        const line = tradeLine(t);
        return {
          id: String(t.id),
          ticker: String(t.ticker),
          at: toIso(t.entry_filled_at ?? t.created_at),
          headline: String(t.headline ?? ""),
          url: String(t.source_url ?? ""),
          status: String(t.status),
          familyQty: fq,
          familyPnl: pnl == null ? null : pnl * share,
          returnPct: n(t.return_pct),
          kind: line.kind,
          plain: line.text,
          thesis: t.thesis ? String(t.thesis).split("\n")[0] : null,
        };
      }),
      completed: sum.completed,
      required: sum.required,
      daysLeft: sum.daysLeft,
      curve: sum.curve.map((p) => ({ t: p.t, label: p.label, date: p.date, value: Number(p.equity) * share })),
      lastUpdated: sum.lastUpdated,
    };
  });
}
export type FamilyData = Extract<Awaited<ReturnType<typeof loadFamily>>, { ok: true }>["data"];

export async function loadFamilies() {
  return load(async (s) => {
    const { cfg } = await latestConfig(s);
    const sum = await summary(s, cfg);
    const share = FAMILY_SHARE_PCT / 100;
    const equity = sum.equity ?? STARTING_EQUITY;
    return {
      capacity: FAMILY_CAPACITY,
      sharePct: FAMILY_SHARE_PCT,
      asOf: sum.asOf,
      recorded: sum.equity != null,
      bookValue: equity,
      families: FAMILIES.map((f) => ({ ...f, value: equity * share, start: STARTING_EQUITY * share, pnl: (equity - STARTING_EQUITY) * share, returnPct: sum.returnPct })),
    };
  });
}
export type FamiliesData = Extract<Awaited<ReturnType<typeof loadFamilies>>, { ok: true }>["data"];

// ---------------------------------------------------------------- Owner
export async function loadOwner() {
  return load(async (s) => {
    const { cfg } = await latestConfig(s);
    const sum = await summary(s, cfg);
    const positions = await latestPositions(s);
    const breaches = (await s.getState<{ breaches?: string[]; at?: string }>("reconciler_breaches")) ?? null;
    const trades = (await s.select("trades", { eq: { dry_run: false }, order: { col: "created_at", asc: false }, limit: 300 })).filter((t) => t.status !== "planned");
    const calls = await s.select("llm_calls", { order: { col: "created_at", asc: false }, limit: 20000 });
    const today = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
    const costTotal = calls.reduce((a, c) => a + Number(c.cost_usd || 0), 0);
    const costToday = calls.filter((c) => String(c.cost_date) === today).reduce((a, c) => a + Number(c.cost_usd || 0), 0);
    const costDays = new Set(calls.map((c) => String(c.cost_date))).size;
    const [decideRun] = await s.select("job_runs", { eq: { job: "decide" }, order: { col: "started_at", asc: false }, limit: 1 });
    const kill = decideRun?.summary?.entries?.kill ?? null;
    const largest = positions.rows.reduce((a, p) => Math.max(a, Number(p.pct_of_equity) || 0), 0);
    const overdue = trades.filter((t) => ["open", "exit_submitted"].includes(t.status) && String(t.planned_exit_date) < today).length;
    const halts: string[] = [];
    if (cfg.halt_new_entries) halts.push("new buying halted by Karthik's condition");
    if (cfg.flatten_all) halts.push("flatten all is on");
    if (cfg.end_pilot_early) halts.push("pilot ended early by Karthik's condition");
    for (const r of kill?.reasons ?? []) halts.push(String(r));
    if (kill?.llmHalted) halts.push("model spend limit reached for the day");
    for (const b of breaches?.breaches ?? []) halts.push(`reconciler: ${b}`);
    const pnl = sum.equity == null ? null : sum.equity - STARTING_EQUITY;
    const f2 = (v: number | null) => (v == null ? "not known yet" : Math.abs(v) < 0.005 ? "unchanged" : `${v > 0 ? "up" : "down"} ${Math.abs(v).toFixed(2)}%`);
    const parts: string[] = [];
    if (sum.equity == null) parts.push("No portfolio value has been recorded yet; it starts at $100,000.");
    else {
      parts.push(`The paper portfolio is worth $${sum.equity.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}, ${f2(sum.returnPct)} from the $100,000 start.`);
      parts.push(sum.spyReturnPct == null ? "The comparison with the S&P 500 (SPY) is not available yet." : `Over the same time SPY is ${f2(sum.spyReturnPct)}.`);
    }
    parts.push(`${sum.completed} of ${sum.required} trades are complete (bought and sold), ${sum.openCount} are open, and ${sum.daysLeft} trading day${sum.daysLeft === 1 ? "" : "s"} are left.`);
    parts.push(`Running the system has cost $${costTotal.toFixed(2)} in AI calls so far.`);
    parts.push(halts.length ? "New buying is halted right now." : "No safety stop is active.");
    return {
      summary: sum,
      paragraph: parts.join(" "),
      cfg,
      positions: positions.rows.map((p) => ({ ticker: String(p.ticker), value: Number(p.market_value), pct: Number(p.pct_of_equity) })),
      largestPct: largest,
      overdue,
      halts,
      reconcilerAt: breaches?.at ?? null,
      killChecked: !!kill,
      pnl,
      costTotal,
      costToday,
      costDays,
      tradesTotal: trades.length,
      latest: trades.slice(0, 8).map((t) => ({ id: String(t.id), ticker: String(t.ticker), at: toIso(t.created_at), url: String(t.source_url ?? ""), ...tradeLine(t) })),
    };
  });
}
export type OwnerData = Extract<Awaited<ReturnType<typeof loadOwner>>, { ok: true }>["data"];

/** "someone@example.com" -> "…@example.com"; anything unparseable -> "unknown". */
export function maskSender(addr: string | null | undefined): string {
  const m = /@([A-Za-z0-9.-]+\.[A-Za-z]{2,})\s*>?\s*$/.exec(addr ?? "");
  return m ? `…@${m[1].toLowerCase()}` : "unknown";
}

/** Replaces every email address in free text with its masked form. */
export function maskEmails(text: string | null | undefined): string | null {
  if (text == null) return null;
  return text.replace(/[A-Za-z0-9._%+-]+@([A-Za-z0-9.-]+\.[A-Za-z]{2,})/g, (_m, d) => `…@${String(d).toLowerCase()}`);
}
