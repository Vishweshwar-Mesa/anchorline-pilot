import { OPERATOR_FIELDS, STARTING_EQUITY, defaultConfig, readEnv, PilotConfig } from "../config";
import { PostgresStore } from "../store/postgres";
import { Row, Store } from "../store/types";
import { category } from "../jobs/report";

/**
 * Dashboard reads. Server-only (service role). Every number shown comes from a table in
 * db/migrations/0001_init.sql; anything unknown is null and the page shows "-" with a reason.
 */

export type Loaded<T> = { ok: true; data: T; loadedAt: string } | { ok: false; error: string; loadedAt: string };

const JOB_NAMES = ["mail-poll", "ingest", "decide", "report", "after-open", "final-flatten", "settle"];
const STALE_HOURS = 36;

function store(): Store {
  return PostgresStore.fromEnv();
}

function errMsg(e: unknown): string {
  const m = String((e as any)?.message ?? e);
  if (/DATABASE_URL/.test(m)) return "database not configured";
  return m.replace(/https?:\/\/\S+/g, "[url]").slice(0, 160);
}

async function load<T>(fn: (s: Store) => Promise<T>): Promise<Loaded<T>> {
  const loadedAt = new Date().toISOString();
  try {
    return { ok: true, data: await fn(store()), loadedAt };
  } catch (e) {
    return { ok: false, error: errMsg(e), loadedAt };
  }
}

const n = (v: unknown): number | null => (v === null || v === undefined || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));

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
}

async function summary(s: Store, cfg: PilotConfig): Promise<Summary> {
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
  const curve: EquityPoint[] = curvePoints.map((x) => {
    const eq = Number(x.equity);
    const sp = n(x.spy_price);
    return {
      t: x.taken_at,
      date: x.trade_date,
      label: x.label,
      equity: eq,
      spy: sp,
      portfolioPct: ((eq - STARTING_EQUITY) / STARTING_EQUITY) * 100,
      spyPct: sp != null && baseSpy ? ((sp - baseSpy) / baseSpy) * 100 : null,
    };
  });
  const closed = await s.select("trades", { eq: { status: "closed", dry_run: false }, limit: 2000 });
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
    lastUpdated: [last?.taken_at, runs[0]?.finished_at ?? runs[0]?.started_at].filter(Boolean).sort().pop() ?? null,
  };
}

async function latestConfig(s: Store): Promise<{ cfg: PilotConfig; version: number | null }> {
  const [row] = await s.select("config_versions", { order: { col: "version", asc: false }, limit: 1 });
  const base = defaultConfig();
  const cfg: PilotConfig = { ...base, ...((row?.config as PilotConfig) ?? {}) };
  for (const k of OPERATOR_FIELDS) (cfg as any)[k] = (base as any)[k]; // same rule as the jobs: cost and model limits come from code/env
  return { cfg, version: row ? Number(row.version) : null };
}

async function latestPositions(s: Store) {
  const recent = await s.select("positions_snapshots", { order: { col: "taken_at", asc: false }, limit: 200 });
  if (!recent.length) return { takenAt: null as string | null, rows: [] as Row[] };
  const takenAt = recent[0].taken_at;
  return { takenAt, rows: recent.filter((r) => r.taken_at === takenAt).sort((a, b) => Number(b.market_value) - Number(a.market_value)) };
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
    const configs = await s.select("config_versions", { order: { col: "version", asc: false }, limit: 100 });
    const contracts = await s.select("format_contracts", { order: { col: "version", asc: false }, limit: 50 });
    const emails = (await s.select("emails", { order: { col: "created_at", asc: false }, limit: 200 })).map((e) => ({
      id: e.id,
      // Public page: an unverified email's sender and subject are third-party personal data. Only the sender's
      // domain is shown and any address in the reason is masked. The full text stays in the DB and in Karthik's report.
      from_addr: e.verified ? e.from_addr : maskSender(e.from_addr),
      subject: e.verified ? e.subject : "(hidden on the public page)",
      received_at: e.received_at,
      verified: !!e.verified,
      verify_reason: e.verified ? e.verify_reason : maskEmails(e.verify_reason),
      status: e.status,
      outcome: e.outcome,
      config_version: e.config_version,
      ack_sent: !!e.ack_sent,
    }));
    const outbound = (await s.select("outbound_emails", { order: { col: "created_at", asc: false }, limit: 100 })).map((o) => ({
      id: o.id,
      kind: o.kind,
      subject: o.subject,
      status: o.status,
      error: o.error,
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
          { stage: "Full analysis (Sonnet)", value: n(ds.thesis?.scored) },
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
    const family = (m: string) => (/haiku/.test(m) ? "Haiku (first pass)" : /sonnet/.test(m) ? "Sonnet (full analysis)" : /gemini/.test(m) ? "Gemini (backup)" : "Other");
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
    };
  });
}
export type KarthikData = Extract<Awaited<ReturnType<typeof loadKarthik>>, { ok: true }>["data"];

// ---------------------------------------------------------------- Family
export async function loadFamily() {
  return load(async (s) => {
    const { cfg } = await latestConfig(s);
    const env = readEnv();
    const share = env.FAMILY_SHARE_PCT / 100;
    const sum = await summary(s, cfg);
    const positions = await latestPositions(s);
    const trades = (await s.select("trades", { eq: { dry_run: false }, order: { col: "created_at", asc: false }, limit: 200 })).filter((t) => ["open", "closed", "exit_submitted"].includes(t.status));
    const weekAgo = Date.now() - 7 * 86_400_000;
    const sentences: { t: string; text: string }[] = [];
    for (const t of trades) {
      const qty = n(t.qty);
      const famQty = qty != null ? qty * share : null;
      const share2 = famQty == null ? "a share" : famQty >= 1 ? `about ${famQty.toFixed(1)} shares` : `a fraction (${famQty.toFixed(2)}) of a share`;
      if (t.entry_filled_at && new Date(t.entry_filled_at).getTime() >= weekAgo)
        sentences.push({ t: t.entry_filled_at, text: `We bought ${share2} of ${t.ticker} for your family because of this news: "${t.headline}".` });
      if (t.status === "closed" && t.exit_filled_at && new Date(t.exit_filled_at).getTime() >= weekAgo) {
        const pnl = n(t.pnl_usd);
        const fam = pnl == null ? null : pnl * share;
        sentences.push({ t: t.exit_filled_at, text: `We sold ${t.ticker}. ${fam == null ? "The result is not known yet." : fam >= 0 ? `Your family's share gained $${fam.toFixed(2)}.` : `Your family's share lost $${Math.abs(fam).toFixed(2)}.`}` });
      }
    }
    sentences.sort((a, b) => b.t.localeCompare(a.t));
    return {
      sharePct: env.FAMILY_SHARE_PCT,
      value: sum.equity == null ? null : sum.equity * share,
      startValue: STARTING_EQUITY * share,
      returnPct: sum.returnPct,
      asOf: sum.asOf,
      holdings: positions.rows.map((p) => ({ ticker: p.ticker, value: Number(p.market_value) * share, qty: Number(p.qty) * share })),
      cash: sum.cash == null ? null : sum.cash * share,
      positionsAt: positions.takenAt,
      sentences: sentences.slice(0, 20),
      curve: sum.curve.map((p) => ({ t: p.t, label: p.label, date: p.date, value: p.equity == null ? null : Number(p.equity) * share })),
      lastUpdated: sum.lastUpdated,
    };
  });
}
export type FamilyData = Extract<Awaited<ReturnType<typeof loadFamily>>, { ok: true }>["data"];

// ---------------------------------------------------------------- Owner
export async function loadOwner() {
  return load(async (s) => {
    const { cfg } = await latestConfig(s);
    const sum = await summary(s, cfg);
    const health = jobHealth(await s.select("job_runs", { order: { col: "started_at", asc: false }, limit: 300 }), Date.now());
    const breaches = (await s.getState<{ breaches?: string[] }>("reconciler_breaches"))?.breaches ?? [];
    const f2 = (v: number | null) => (v == null ? "not known yet" : `${v >= 0 ? "up" : "down"} ${Math.abs(v).toFixed(2)}%`);
    const parts: string[] = [];
    if (sum.equity == null) parts.push("No portfolio value has been recorded yet, so there is nothing to compare.");
    else {
      parts.push(`The paper portfolio is worth $${sum.equity.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}, ${f2(sum.returnPct)} from $100,000.`);
      parts.push(sum.spyReturnPct == null ? "The comparison with the S&P 500 (SPY) is not available yet." : `Over the same period SPY is ${f2(sum.spyReturnPct)}.`);
    }
    parts.push(`${sum.completed} of ${sum.required} required trades are complete and ${sum.openCount} are open.`);
    if (sum.winRate != null) parts.push(`${sum.wins} of the completed trades beat SPY (${sum.winRate.toFixed(0)}%).`);
    parts.push(`No single stock may exceed ${cfg.max_position_pct}% of the portfolio and at least ${cfg.cash_reserve_pct}% is kept in cash.`);
    if (cfg.halt_new_entries || cfg.flatten_all || cfg.end_pilot_early || breaches.length) parts.push("New buying is currently halted.");
    const failed = health.filter((h) => h.last_status === "failed");
    if (failed.length) parts.push(`System note: the last ${failed.map((f) => f.job).join(", ")} run failed.`);
    const positions = await latestPositions(s);
    return { summary: sum, paragraph: parts.join(" "), cfg, positions: positions.rows.map((p) => ({ ticker: String(p.ticker), value: Number(p.market_value) })) };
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
