import { readEnv, sizingBand, STARTING_EQUITY, US_MARKET_HOLIDAYS } from "../config";
import { SLIPPAGE_BUFFER } from "../risk/gate";
import { Row, Store } from "../store/types";
import { COST_FAMILIES, JOB_NAMES, costFamily, latestConfig, load, maskEmails, n, summary, toIso } from "./data";

/**
 * Read-only loaders for the committee and admin pages. Same rules as data.ts: every figure comes from a
 * stored row, unknown stays null, nothing is estimated unless the page says so. Public pages: email
 * addresses are masked, raw jsonb columns are never returned, error text is scrubbed.
 */

// ---------------------------------------------------------------- time helpers
const fmtParts = (v: unknown, tz: string, o: Intl.DateTimeFormatOptions) => {
  const d = new Date(toIso(v));
  return isNaN(d.getTime()) ? null : new Intl.DateTimeFormat("en-GB", { timeZone: tz, ...o }).format(d);
};
/** US Eastern calendar date "YYYY-MM-DD". */
export function etDate(v: unknown): string {
  const d = new Date(toIso(v));
  if (isNaN(d.getTime())) return String(v ?? "").slice(0, 10);
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
}
export const etClock = (v: unknown) => { const s = fmtParts(v, "America/New_York", { hour: "2-digit", minute: "2-digit", hour12: false }); return s ? `${s} ET` : "-"; };
export const istClock = (v: unknown) => { const s = fmtParts(v, "Asia/Kolkata", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", hour12: false }); return s ? `${s} IST` : "-"; };

/** Weekdays between two ISO dates, inclusive. */
function weekdays(from: string, to: string): string[] {
  const out: string[] = [];
  for (let t = Date.parse(`${from}T12:00:00Z`); t <= Date.parse(`${to}T12:00:00Z`); t += 86_400_000) {
    const d = new Date(t);
    const iso = d.toISOString().slice(0, 10);
    if (d.getUTCDay() !== 0 && d.getUTCDay() !== 6 && !US_MARKET_HOLIDAYS.includes(iso)) out.push(iso);
  }
  return out;
}

/** Removes anything that must never appear on a public page: addresses, URLs with credentials, keys. */
export function scrub(text: unknown, max = 600): string | null {
  if (text == null) return null;
  let s = String(text);
  s = s.replace(/postgres(ql)?:\/\/\S+/gi, "[database]");
  s = s.replace(/\b(sk-ant-[A-Za-z0-9_-]+|sk-[A-Za-z0-9_-]{12,}|AIza[0-9A-Za-z_-]{20,}|AQ\.[0-9A-Za-z_-]{20,}|PK[A-Z0-9]{14,}|xox[a-z]-[A-Za-z0-9-]+)\b/g, "[secret]");
  s = s.replace(/(authorization|bearer|api[_-]?key|secret|password|token)(["':=\s]+)[^\s"',;]+/gi, "$1$2[secret]");
  s = maskEmails(s) ?? "";
  return s.length > max ? `${s.slice(0, max)}…` : s;
}

// ---------------------------------------------------------------- job schedule (from vercel.json and the jobs route chain)
export interface JobSlot { job: string; what: string; fromUtc: number; toUtc: number; ist: string; et: string; trigger: string }
const hm = (h: number, m = 0) => h * 60 + m;
export const JOB_SCHEDULE: JobSlot[] = [
  { job: "mail-poll", what: "Reads the pilot mailbox and acts only on verified email from Karthik.", fromUtc: hm(12), toUtc: hm(13, 59), ist: "17:30 IST, again just before decide", et: "07:00 ET", trigger: "Vercel Cron 12:00 UTC daily; also chained before decide" },
  { job: "ingest", what: "Collects news and filings from the four feeds (SEC EDGAR, Alpaca News, Finnhub, PR Newswire).", fromUtc: hm(13), toUtc: hm(13, 59), ist: "18:30-19:29 IST", et: "08:00-08:59 ET", trigger: "First phase of decide; its own GitHub cron (12:03 UTC) is a backup" },
  { job: "decide", what: "Scores the news, runs every risk rule and queues buy orders for the US open.", fromUtc: hm(13), toUtc: hm(13, 59), ist: "18:30-19:29 IST", et: "08:00-08:59 ET", trigger: "Vercel Cron 13:00 UTC weekdays, continues itself until done" },
  { job: "report", what: "Emails Karthik the evening report before the US open, also on quiet days.", fromUtc: hm(13), toUtc: hm(14, 29), ist: "right after decide; backup 19:30 IST", et: "right after decide; backup 09:00 ET", trigger: "Chained after decide; Vercel Cron 14:00 UTC is the backup" },
  { job: "after-open", what: "Records fills, places stop-loss and take-profit orders, takes the first snapshot of the day.", fromUtc: hm(15), toUtc: hm(15, 59), ist: "20:30-21:29 IST", et: "10:00-10:59 ET", trigger: "Vercel Cron 15:00 UTC weekdays" },
  { job: "final-flatten", what: "Sells everything due today before the close (every position on 18 Dec).", fromUtc: hm(19), toUtc: hm(19, 59), ist: "00:30-01:29 IST (next day)", et: "14:00-14:59 ET", trigger: "Vercel Cron 19:00 UTC weekdays" },
  { job: "settle", what: "Closes the day: records results, compares each trade with SPY, updates source trust.", fromUtc: hm(22), toUtc: hm(22, 59), ist: "03:30-04:29 IST (next day)", et: "17:00-17:59 ET", trigger: "Vercel Cron 22:00 UTC weekdays" },
];

/** A few plain numbers from a job's stored summary. Never returns email subjects or raw jsonb. */
export function runKeyNumbers(job: string, sm: any): string {
  if (!sm || typeof sm !== "object") return "-";
  try {
    if (sm.reason) return String(sm.reason);
    if (job === "mail-poll") return `${n(sm.fetched) ?? 0} email(s) read${sm.enforce ? ", conditions enforced" : ""}${sm.reportTriggered ? ", report re-sent" : ""}`;
    if (job === "ingest") return (sm.feeds ?? []).map((f: any) => `${f.source_id} ${f.status} ${f.count ?? 0}`).join(", ") || "-";
    if (job === "decide") {
      const parts = [`phase ${sm.phase ?? "-"}`];
      if (sm.candidates?.items != null) parts.push(`${sm.candidates.items} items read`);
      if (sm.triage?.scored != null) parts.push(`${sm.triage.scored} scored`);
      if (sm.thesis?.scored != null) parts.push(`${sm.thesis.scored} full analyses`);
      if (sm.entries) parts.push(`${(sm.entries.placed ?? []).length} buy order(s), ${sm.entries.rejected ?? 0} rejected at the gate`);
      return parts.join(", ");
    }
    if (job === "report") return `email ${sm.status ?? "-"}${sm.quiet ? ", quiet day" : ""}`;
    if (job === "after-open" || job === "settle") {
      const eq = n(sm.snapshot?.equity);
      return `${(sm.entries ?? []).length} entry update(s), ${(sm.exits ?? []).length} exit(s)${eq != null ? `, equity $${eq.toLocaleString("en-US", { maximumFractionDigits: 2 })}` : ""}${sm.waiting ? `, ${sm.waiting} waiting` : ""}`;
    }
    if (job === "final-flatten") return sm.note ? String(sm.note) : `${(sm.orders ?? []).length} sell order(s), ${sm.tif ?? "-"} orders${sm.lastDay ? ", last pilot day" : ""}`;
  } catch {
    /* fall through */
  }
  return "-";
}

export type CellStatus = "ok" | "failed" | "partial" | "running" | "skipped" | "missed" | "pending" | "due" | "not_live" | "weekend";
export interface RunCell { job: string; day: string; status: CellStatus; runs: number; started: string | null; finished: string | null; durationS: number | null; error: string | null; numbers: string; note?: string }

const RANK: Record<string, number> = { ok: 5, skipped: 4, partial: 3, running: 2, failed: 1 };

// ---------------------------------------------------------------- Job runs
export async function loadRuns() {
  return load(async (s) => {
    const env = readEnv();
    const runs = await s.select("job_runs", { order: { col: "started_at", asc: false }, limit: 400 });
    const ingestEvents = (await s.select("events", { eq: { step: "ingest" }, order: { col: "created_at", asc: false }, limit: 200 })).filter((e) => e.job === "decide");
    const days = weekdays(env.PILOT_START, env.PILOT_END);
    const now = Date.now();
    const firstRun = runs.length ? runs.map((r) => toIso(r.started_at)).sort()[0] : null;
    const liveFrom = firstRun ? etDate(firstRun) : null;
    const grid: RunCell[][] = JOB_SCHEDULE.map((slot) =>
      days.map((day): RunCell => {
        const mine = runs.filter((r) => r.job === slot.job && etDate(r.started_at) === day);
        const start = Date.parse(`${day}T00:00:00Z`) + slot.fromUtc * 60_000;
        const end = Date.parse(`${day}T00:00:00Z`) + (slot.toUtc + 10) * 60_000;
        if (mine.length) {
          const best = [...mine].sort((a, b) => (RANK[b.status] ?? 0) - (RANK[a.status] ?? 0))[0];
          const st = toIso(best.started_at), fin = best.finished_at ? toIso(best.finished_at) : null;
          return { job: slot.job, day, status: best.status as CellStatus, runs: mine.length, started: st, finished: fin, durationS: fin ? Math.max(0, (Date.parse(fin) - Date.parse(st)) / 1000) : null, error: best.status === "failed" ? scrub(best.error, 200) : null, numbers: runKeyNumbers(slot.job, best.summary) };
        }
        if (slot.job === "ingest") {
          const ev = ingestEvents.find((e) => etDate(e.created_at) === day);
          if (ev) return { job: slot.job, day, status: "ok", runs: 1, started: toIso(ev.created_at), finished: null, durationS: null, error: null, numbers: scrub(ev.output, 160) ?? "-", note: "ran as the first phase of decide" };
        }
        const base = { job: slot.job, day, runs: 0, started: null, finished: null, durationS: null, error: null, numbers: "-" };
        if (liveFrom && day < liveFrom) return { ...base, status: "not_live", note: `the system went live on ${liveFrom.slice(8)} Dec; nothing ran this day` };
        if (!liveFrom) return { ...base, status: now > end ? "missed" : "pending" };
        if (now > end) return { ...base, status: "missed", note: "its window has passed with no recorded run" };
        if (now >= start) return { ...base, status: "due", note: "inside its window now; Vercel Cron fires anywhere in the hour" };
        return { ...base, status: "pending", note: `window opens ${istClock(new Date(start).toISOString())}` };
      }),
    );
    const history = runs.slice(0, 300).map((r) => {
      const st = toIso(r.started_at), fin = r.finished_at ? toIso(r.finished_at) : null;
      return { id: String(r.id), job: String(r.job), runKey: String(r.run_key).replace(/@\S+/g, "…"), status: String(r.status), started: st, finished: fin, durationS: fin ? Math.max(0, (Date.parse(fin) - Date.parse(st)) / 1000) : null, error: scrub(r.error, 240), numbers: runKeyNumbers(String(r.job), r.summary) };
    });

    // plain-language feedback, written from the grid (outcomes, not intent)
    const feedback: { level: "ok" | "warn" | "bad" | "info"; text: string; todo?: string }[] = [];
    const notLive = days.filter((d) => grid.every((row) => row[days.indexOf(d)].status === "not_live"));
    if (notLive.length) feedback.push({ level: "warn", text: `${notLive.map((d) => `${Number(d.slice(8))} Dec`).join(", ")}: no job ran. The pilot system went live on ${liveFrom ? `${Number(liveFrom.slice(8))} Dec` : "a later day"}, so the pilot has ${days.length - notLive.length} trading days, not ${days.length}.`, todo: "Nothing to fix. The remaining trading days carry the pilot; 14 Dec cannot be replayed with real orders." });
    for (const row of grid) for (const c of row) {
      if (c.status === "missed") feedback.push({ level: "bad", text: `${c.job} did not run on ${Number(c.day.slice(8))} Dec. Its window (${JOB_SCHEDULE.find((j) => j.job === c.job)?.ist}) has passed.`, todo: c.job === "settle" || c.job === "after-open" ? "Run it by hand from GitHub Actions (jobs workflow, Run workflow). It is idempotent and catches up the day." : "Check the Vercel Cron log for that hour, then run it by hand from GitHub Actions. Jobs are idempotent." });
      if (c.status === "failed") feedback.push({ level: "bad", text: `${c.job} failed on ${Number(c.day.slice(8))} Dec: ${c.error ?? "no error text"}.`, todo: "Read the error in the Logs page, fix the cause, then run the job again. A re-run never double-trades." });
      if (c.status === "partial" || c.status === "running") feedback.push({ level: "warn", text: `${c.job} on ${Number(c.day.slice(8))} Dec is ${c.status}: it started but has not finished.`, todo: "It continues itself; if it stays like this for more than 15 minutes, run it again by hand." });
    }
    const done = grid.flat().filter((c) => c.status === "ok" || c.status === "skipped");
    if (done.length) {
      const byDay = new Map<string, string[]>();
      for (const c of done) byDay.set(c.day, [...(byDay.get(c.day) ?? []), c.job]);
      for (const [day, jobs] of byDay) feedback.push({ level: "ok", text: `${Number(day.slice(8))} Dec: ${jobs.join(", ")} ran and finished.` });
    }
    const pending = grid.flat().filter((c) => c.status === "pending" || c.status === "due");
    if (pending.length) {
      const next = pending.filter((c) => c.status === "due").concat(pending.filter((c) => c.status === "pending"))[0];
      feedback.push({ level: "info", text: `${pending.length} scheduled run(s) are still ahead in the pilot window. Next: ${next.job} on ${Number(next.day.slice(8))} Dec (${JOB_SCHEDULE.find((j) => j.job === next.job)?.ist}).` });
    }
    const offWindow = runs.filter((r) => { const slot = JOB_SCHEDULE.find((j) => j.job === r.job); if (!slot || r.job === "mail-poll") return false; const d = new Date(toIso(r.started_at)); const m = d.getUTCHours() * 60 + d.getUTCMinutes(); return m < slot.fromUtc - 5 || m > slot.toUtc + 30; });
    if (offWindow.length) feedback.push({ level: "info", text: `${offWindow.length} run(s) started outside their usual window (${[...new Set(offWindow.map((r) => r.job))].join(", ")}). These were started by hand or by a backup trigger; jobs are idempotent, so an extra run never repeats an order.` });
    feedback.push({ level: "info", text: "GitHub scheduled runs have not fired for this repository, so Vercel Cron is the scheduler in practice. On the free plan it fires once a day, anywhere inside its hour; decide continues itself until it is done." });
    return { days, liveFrom, schedule: JOB_SCHEDULE, grid, history, feedback, totalRuns: runs.length, now: new Date(now).toISOString() };
  });
}
export type RunsData = Extract<Awaited<ReturnType<typeof loadRuns>>, { ok: true }>["data"];

// ---------------------------------------------------------------- Orders
const isFailedOrder = (st: string) => ["expired", "canceled", "cancelled", "rejected", "error", "not_filled"].includes(st);

/** Reference price for an order: the gate's recorded price, else the sized notional, else what the broker recorded. */
function refPrice(t: Row | undefined, o: Row): { price: number | null; basis: string } {
  const checks: any[] = t?.gate_result?.checks ?? [];
  const inp = n(t?.gate_result?.inputs?.price);
  if (inp != null) return { price: inp, basis: "price recorded by the risk gate at decision time" };
  const m = /price ([\d.]+)/.exec(checks.find((c) => c.name === "min_price")?.detail ?? "");
  if (m) return { price: Number(m[1]), basis: "price recorded by the risk gate at decision time" };
  const sz = t?.gate_result?.size;
  if (sz && n(sz.est_notional) && n(sz.qty)) return { price: Number(sz.est_notional) / Number(sz.qty) / SLIPPAGE_BUFFER, basis: "sized notional divided by the 5% price buffer" };
  const fp = n(o.filled_avg_price) ?? n(o.limit_price) ?? n(o.stop_price) ?? n(o.raw?.filled_avg_price);
  return fp != null ? { price: fp, basis: "price on the order" } : { price: null, basis: "no price recorded" };
}

export interface Diagnosis { title: string; what: string; cause: string; fix: string; incident?: boolean }

function diagnose(o: Row, t: Row | undefined): Diagnosis | null {
  const st = String(o.status);
  const tradeFailed = t && ["not_filled", "rejected", "cancelled"].includes(String(t.status));
  if (!isFailedOrder(st) && !tradeFailed) return null;
  if (o.time_in_force === "opg" && (st === "expired" || st === "canceled")) {
    return {
      incident: true,
      title: "Expired at the open with no fill (known incident, 15 Dec 2026)",
      what: `A market-on-open (time in force "opg") ${o.side} of ${o.qty} ${t?.ticker ?? ""} was accepted by the Alpaca paper account before the open and expired at 09:30-09:32 ET with 0 shares filled. The stock traded normally that morning.`,
      cause: "Alpaca paper accounts simulate opening-auction orders and can let them lapse. It was not a price, cash or rule problem: the order was valid and the account had cash.",
      fix: "Shipped the same day: buys are now market DAY orders queued before 09:30 ET, which fill at the open; the mock broker refuses opg and cls orders, so the deploy-gate evals fail if auction orders ever come back. The trade is recorded as NOT bought; no P&L was invented.",
    };
  }
  const reason = scrub(o.status_reason, 200);
  if (st === "rejected") return { title: "Refused by the paper broker", what: `The broker refused this ${o.side} order.`, cause: reason ?? "The broker gave no reason.", fix: "No retry with a weaker reason. The idea can only come back with new news on a later run." };
  if (st === "canceled" || st === "cancelled") return { title: "Cancelled", what: `This ${o.purpose} order was cancelled before it filled.`, cause: reason ?? (o.purpose === "oco" ? "A protective order is cancelled when the position is sold another way." : "Cancelled by the system or the broker; no reason was recorded."), fix: "Nothing to do unless the trade shows an open position without protection; the reconciler checks that every run." };
  if (st === "expired") return { title: "Expired with no fill", what: `This ${o.time_in_force} order expired with ${n(o.filled_qty) ?? 0} shares filled.`, cause: reason ?? "A day order expires at the close if it is not filled.", fix: "Recorded as not filled. The next run decides again from fresh news." };
  if (st === "error") return { title: "Not sent: error", what: "The order could not be sent to the paper broker.", cause: reason ?? "No error text was recorded.", fix: "See the Logs page for the run. Jobs are idempotent, so a re-run sends it once at most." };
  return { title: "Trade not completed", what: `The trade's status is "${t?.status}".`, cause: reason ?? "See the order status timeline.", fix: "Recorded as is; nothing is invented." };
}

export async function loadOrders() {
  return load(async (s) => {
    const orders = await s.select("orders", { order: { col: "submitted_at", asc: false }, limit: 500 });
    const tradeIds = [...new Set(orders.map((o) => o.trade_id))];
    const trades = tradeIds.length ? await s.select("trades", { in: { col: "id", values: tradeIds }, limit: 1000 }) : [];
    const fills = tradeIds.length ? await s.select("fills", { in: { col: "trade_id", values: tradeIds }, limit: 2000 }) : [];
    const events = await s.select("events", { order: { col: "created_at", asc: false }, limit: 3000 });
    const tById = new Map(trades.map((t) => [t.id, t]));
    const rows = orders.map((o) => {
      const t = tById.get(o.trade_id);
      const ref = refPrice(t, o);
      const raw = o.raw && typeof o.raw === "object" ? o.raw : {};
      const ticker = String(t?.ticker ?? raw.symbol ?? "");
      const related = events.filter((e) => {
        const txt = `${e.input_summary ?? ""} ${e.output ?? ""}`;
        if (o.client_order_id && txt.includes(String(o.client_order_id))) return true;
        if (o.alpaca_order_id && txt.includes(String(o.alpaca_order_id))) return true;
        // per-ticker lifecycle events (e.g. "entry_not_filled" with input "RYTM") on or after the order's day
        return !!ticker && String(e.input_summary ?? "").trim() === ticker && toIso(e.created_at) >= toIso(o.submitted_at ?? o.updated_at).slice(0, 10);
      });
      const timeline: { at: string; label: string }[] = [];
      if (o.submitted_at) timeline.push({ at: toIso(o.submitted_at), label: "sent to the Alpaca paper account" });
      for (const e of related.slice().reverse()) timeline.push({ at: toIso(e.created_at), label: `${e.job ?? "job"} logged ${e.step}: ${scrub(e.output, 120) ?? "-"}` });
      if (raw.filled_at) timeline.push({ at: toIso(raw.filled_at), label: `filled ${raw.filled_qty ?? "?"} at $${raw.filled_avg_price ?? "?"}` });
      timeline.push({ at: toIso(o.updated_at), label: `status "${o.status}" recorded by the system (last update)` });
      timeline.sort((a, b) => a.at.localeCompare(b.at));
      const fill = fills.filter((f) => f.order_id === o.id);
      return {
        id: String(o.id),
        tradeId: String(o.trade_id),
        ticker,
        side: String(o.side),
        purpose: String(o.purpose),
        qty: Number(o.qty),
        orderType: String(o.order_type),
        tif: String(o.time_in_force),
        orderClass: o.order_class ?? null,
        status: String(o.status),
        statusReason: scrub(o.status_reason, 200),
        submittedAt: o.submitted_at ? toIso(o.submitted_at) : null,
        updatedAt: toIso(o.updated_at),
        refPrice: ref.price,
        refBasis: ref.basis,
        estValue: ref.price != null ? Number(o.qty) * ref.price : null,
        filledQty: n(o.filled_qty),
        filledPrice: n(o.filled_avg_price),
        fills: fill.map((f) => ({ qty: Number(f.qty), price: Number(f.price), at: toIso(f.filled_at) })),
        brokerId: o.alpaca_order_id ? String(o.alpaca_order_id).slice(0, 8) : null,
        clientOrderId: String(o.client_order_id),
        timeline,
        eventCount: related.length,
        trade: t ? { status: String(t.status), reason: String(t.reason ?? ""), headline: String(t.headline ?? ""), url: String(t.source_url ?? ""), source: String(t.source_id ?? ""), score: n(t.score), minScore: n(t.gate_result?.min_score), entryDate: String(t.entry_date ?? ""), dryRun: !!t.dry_run } : null,
        diagnosis: diagnose(o, t),
      };
    });
    const counts = new Map<string, number>();
    for (const r of rows) counts.set(r.status, (counts.get(r.status) ?? 0) + 1);
    return { rows, counts: [...counts.entries()].map(([status, count]) => ({ status, count })).sort((a, b) => b.count - a.count), failed: rows.filter((r) => r.diagnosis).length };
  });
}
export type OrdersData = Extract<Awaited<ReturnType<typeof loadOrders>>, { ok: true }>["data"];

// ---------------------------------------------------------------- Logs
export const LOG_LEVELS = ["info", "warn", "error", "halt"] as const;

/** Hides the sender and subject of other people's emails on the public log. */
function maskEmailEvent(step: string, text: string | null): string | null {
  if (text == null) return null;
  if (!/^email_/.test(step)) return text;
  return text.replace(/subject\s+"[^"]*"/gi, "subject (hidden on the public page)");
}

export async function loadLogs(filter: { level?: string; job?: string }) {
  return load(async (s) => {
    const level = LOG_LEVELS.includes(filter.level as any) ? filter.level : undefined;
    const job = filter.job && [...JOB_NAMES, "enforce"].includes(filter.job) ? filter.job : undefined;
    const eq: Row = {};
    if (level) eq.level = level;
    if (job) eq.job = job;
    const rows = await s.select("events", { eq, order: { col: "created_at", asc: false }, limit: 300 });
    const all = await s.select("events", { order: { col: "created_at", asc: false }, limit: 5000 });
    const byLevel = new Map<string, number>(), byJob = new Map<string, number>();
    for (const e of all) {
      byLevel.set(e.level, (byLevel.get(e.level) ?? 0) + 1);
      byJob.set(e.job ?? "other", (byJob.get(e.job ?? "other") ?? 0) + 1);
    }
    return {
      level: level ?? null,
      job: job ?? null,
      total: all.length,
      byLevel: [...byLevel.entries()].map(([k, v]) => ({ key: k, count: v })),
      byJob: [...byJob.entries()].map(([k, v]) => ({ key: k, count: v })).sort((a, b) => b.count - a.count),
      rows: rows.map((e) => ({
        id: String(e.id),
        at: toIso(e.created_at),
        job: e.job ?? null,
        runKey: e.run_key ? String(e.run_key).replace(/@\S+/g, "…") : null,
        step: String(e.step),
        level: String(e.level),
        input: maskEmailEvent(String(e.step), scrub(e.input_summary, 400)),
        output: maskEmailEvent(String(e.step), scrub(e.output, 600)),
        reasoning: maskEmailEvent(String(e.step), scrub(e.reasoning, 300)),
      })),
    };
  });
}
export type LogsData = Extract<Awaited<ReturnType<typeof loadLogs>>, { ok: true }>["data"];

// ---------------------------------------------------------------- Cost and ROI
export async function loadRoi() {
  return load(async (s) => {
    const env = readEnv();
    const { cfg } = await latestConfig(s);
    const sum = await summary(s, cfg);
    const calls = await s.select("llm_calls", { order: { col: "created_at", asc: false }, limit: 20000 });
    const byDay = new Map<string, Record<string, number>>();
    const callsByDay = new Map<string, number>();
    const byPurpose = new Map<string, { calls: number; cost: number }>();
    let total = 0;
    for (const c of calls) {
      const d = String(c.cost_date).slice(0, 10);
      const fam = costFamily(String(c.model));
      const row = byDay.get(d) ?? {};
      const cost = Number(c.cost_usd || 0);
      row[fam] = (row[fam] ?? 0) + cost;
      byDay.set(d, row);
      callsByDay.set(d, (callsByDay.get(d) ?? 0) + 1);
      const p = byPurpose.get(String(c.purpose)) ?? { calls: 0, cost: 0 };
      p.calls++;
      p.cost += cost;
      byPurpose.set(String(c.purpose), p);
      total += cost;
    }
    const series = [...byDay.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([date, v]) => ({ date, ...v })) as ({ date: string } & Record<string, number>)[];
    let cum = 0;
    const cumulative = series.map((r) => { cum += COST_FAMILIES.reduce((a, k) => a + Number(r[k] ?? 0), 0) + Number(r.Other ?? 0); return { date: r.date, total: cum }; });
    const dayTotals = series.map((r) => ({ date: r.date, total: COST_FAMILIES.reduce((a, k) => a + Number(r[k] ?? 0), 0) + Number(r.Other ?? 0), calls: callsByDay.get(r.date) ?? 0 }));
    const days = series.length;
    const avgPerDay = days ? total / days : null;
    const today = etDate(new Date());
    const spendToday = dayTotals.find((d) => d.date === today)?.total ?? 0;
    const lastCostDay = series[series.length - 1]?.date ?? null;
    const pilotDays = weekdays(env.PILOT_START, env.PILOT_END);
    const remaining = pilotDays.filter((d) => d > (lastCostDay ?? today) && d >= today).length;
    const trades = await s.select("trades", { eq: { dry_run: false }, limit: 2000 });
    const orders = await s.select("orders", { limit: 3000 });
    const triage = byPurpose.get("triage")?.calls ?? 0;
    const filled = trades.filter((t) => t.entry_filled_at).length;
    const completed = trades.filter((t) => t.status === "closed").length;
    const pnl = sum.equity != null ? sum.equity - STARTING_EQUITY : null;
    const per = (d: number) => (d > 0 ? total / d : null);
    return {
      total,
      days,
      avgPerDay,
      spendToday,
      today,
      maxDay: dayTotals.reduce((a, d) => Math.max(a, d.total), 0),
      remaining,
      projectedPilot: avgPerDay != null ? total + avgPerDay * remaining : null,
      projectedYear: avgPerDay != null ? avgPerDay * 252 : null,
      alert: cfg.daily_llm_alert_usd,
      kill: cfg.daily_llm_kill_usd,
      series,
      cumulative,
      dayTotals,
      purposes: [...byPurpose.entries()].map(([purpose, v]) => ({ purpose, ...v })).sort((a, b) => b.cost - a.cost),
      calls: calls.length,
      scoredItems: triage,
      orders: orders.length,
      filled,
      completed,
      perItem: per(triage),
      perOrder: per(orders.length),
      perFilled: per(filled),
      perCompleted: per(completed),
      pnl,
      equity: sum.equity,
      costToPnl: pnl != null && pnl !== 0 ? total / Math.abs(pnl) : null,
      families: Number(process.env.FAMILY_COUNT) >= 1 ? Math.min(50, Math.round(Number(process.env.FAMILY_COUNT))) : 14,
      models: { triage: cfg.triage_model, thesis: cfg.thesis_model },
    };
  });
}
export type RoiData = Extract<Awaited<ReturnType<typeof loadRoi>>, { ok: true }>["data"];

// ---------------------------------------------------------------- Committee decisions
export interface DecisionRecord {
  kind: "trade" | "rejected";
  id: string;
  ticker: string;
  tradeDate: string;
  headline: string | null;
  url: string | null;
  publishedAt: string | null;
  source: string | null;
  ai: { eventType: string | null; materiality: number | null; confidence: number | null; direction: string | null; expectedReaction: boolean | null; specificEvent: boolean | null; thesis: string[]; riskFlags: string[]; unsure: boolean; unsureReason: string | null; model: string | null } | null;
  score: number | null;
  minScore: number | null;
  inputs: { materiality: number | null; confidence: number | null; sourceTrust: number | null; eventPrior: number | null } | null;
  checks: { name: string; pass: boolean; detail: string }[];
  size: { pct: number; qty: number; estNotional: number; cashAfter: number } | null;
  plannedExit: string | null;
  outcome: string;
  outcomeKind: "good" | "bad" | "neutral" | "pending";
  rejectReason: string | null;
  stage: string | null;
}

function aiOf(a: any, model: unknown): DecisionRecord["ai"] {
  if (!a || typeof a !== "object") return null;
  const thesis = Array.isArray(a.thesis) ? a.thesis.map(String) : a.thesis ? String(a.thesis).split("\n") : [];
  return { eventType: a.event_type ?? null, materiality: n(a.materiality), confidence: n(a.confidence), direction: a.direction ?? null, expectedReaction: typeof a.expected_reaction === "boolean" ? a.expected_reaction : a.expected_reaction === "true" || a.expected_reaction === "yes" ? true : a.expected_reaction === "false" || a.expected_reaction === "no" ? false : null, specificEvent: typeof a.specific_event === "boolean" ? a.specific_event : null, thesis: thesis.filter(Boolean), riskFlags: Array.isArray(a.risk_flags) ? a.risk_flags.map(String) : [], unsure: !!a.unsure, unsureReason: a.unsure_reason ? String(a.unsure_reason) : null, model: model ? String(model) : null };
}

function tradeOutcome(t: Row, orders: Row[]): { text: string; kind: DecisionRecord["outcomeKind"] } {
  const entry = orders.find((o) => o.purpose === "entry");
  const st = String(t.status);
  if (st === "closed") {
    const pnl = n(t.pnl_usd), ex = n(t.excess_return_pct), r = n(t.return_pct);
    return { text: `Bought and sold (${t.exit_reason ?? "exit"}). Result ${pnl == null ? "not recorded" : `${pnl >= 0 ? "+" : "-"}$${Math.abs(pnl).toFixed(2)}`}${r == null ? "" : ` (${r >= 0 ? "+" : ""}${r.toFixed(2)}%)`}, ${ex == null ? "SPY comparison not recorded" : `${ex >= 0 ? "beat" : "trailed"} SPY by ${Math.abs(ex).toFixed(2)} points`}.`, kind: ex == null ? "neutral" : ex >= 0 ? "good" : "bad" };
  }
  if (st === "not_filled") return { text: `NOT bought: the buy order ${entry ? `(${entry.order_type}/${entry.time_in_force}) ended "${entry.status}"` : "was not filled"} with no shares filled. Nothing was held and no result is counted.`, kind: "bad" };
  if (st === "rejected") return { text: `NOT bought: the paper broker refused the order${entry?.status_reason ? ` (${scrub(entry.status_reason, 120)})` : ""}.`, kind: "bad" };
  if (st === "cancelled") return { text: "Cancelled before it filled.", kind: "bad" };
  if (st === "open") return { text: `Held: ${n(t.qty) ?? "?"} shares bought at $${n(t.entry_price)?.toFixed(2) ?? "?"}. Sell planned ${t.planned_exit_date}.`, kind: "pending" };
  if (st === "entry_submitted") return { text: "Buy order queued; not filled yet.", kind: "pending" };
  if (st === "exit_submitted") return { text: "Sell order queued; not filled yet.", kind: "pending" };
  return { text: `Status: ${st}${t.dry_run ? " (dry run, no order sent)" : ""}.`, kind: "neutral" };
}

export async function loadDecisions() {
  return load(async (s) => {
    const { cfg, version } = await latestConfig(s);
    const band = sizingBand(cfg);
    const trades = await s.select("trades", { order: { col: "created_at", asc: false }, limit: 300 });
    const tradeIds = trades.map((t) => t.id);
    const orders = tradeIds.length ? await s.select("orders", { in: { col: "trade_id", values: tradeIds }, limit: 2000 }) : [];
    const candIds = trades.map((t) => t.candidate_id).filter(Boolean);
    const tradeCands = candIds.length ? await s.select("candidates", { in: { col: "id", values: candIds }, limit: 500 }) : [];
    const cById = new Map(tradeCands.map((c) => [c.id, c]));
    // top rejected ideas: those that reached the model's full analysis or the risk gate, best score first, per day
    const late = await s.select("candidates", { in: { col: "stage", values: ["thesis", "gate"] }, order: { col: "created_at", asc: false }, limit: 2000 });
    const rejectedAll = late.filter((c) => c.status !== "accepted" && n(c.score) != null);
    const perDay = new Map<string, Row[]>();
    for (const c of rejectedAll) perDay.set(String(c.trade_date), [...(perDay.get(String(c.trade_date)) ?? []), c]);
    const topRejected = [...perDay.values()].flatMap((list) => list.sort((a, b) => Number(b.score) - Number(a.score)).slice(0, 15));
    const newsIds = [...new Set(topRejected.map((c) => c.news_item_id))];
    const news = newsIds.length ? await s.select("news_items", { in: { col: "id", values: newsIds }, limit: 1000 }) : [];
    const nById = new Map(news.map((x) => [x.id, x]));
    const sources = await s.select("sources", { limit: 50 });
    const sName = new Map(sources.map((x) => [x.id, x.name]));
    const inputsOf = (g: any) => (g?.inputs ? { materiality: n(g.inputs.materiality), confidence: n(g.inputs.confidence), sourceTrust: n(g.inputs.source_trust), eventPrior: n(g.inputs.event_prior) } : null);
    const sizeOf = (g: any) => (g?.size && n(g.size.qty) ? { pct: Number(g.size.pct), qty: Number(g.size.qty), estNotional: Number(g.size.est_notional), cashAfter: Number(g.size.est_cash_after) } : null);

    const records: DecisionRecord[] = [];
    for (const t of trades) {
      const c = cById.get(t.candidate_id);
      const g = t.gate_result ?? c?.gate ?? {};
      const out = tradeOutcome(t, orders.filter((o) => o.trade_id === t.id));
      records.push({
        kind: "trade",
        id: String(t.id),
        ticker: String(t.ticker),
        tradeDate: String(t.entry_date),
        headline: t.headline ?? null,
        url: t.source_url ?? null,
        publishedAt: t.news_published_at ? toIso(t.news_published_at) : null,
        source: sName.get(t.source_id) ?? t.source_id ?? null,
        ai: aiOf(c?.analysis, c?.model) ?? (t.thesis ? { eventType: t.event_type ?? null, materiality: null, confidence: null, direction: "bullish", expectedReaction: null, specificEvent: null, thesis: String(t.thesis).split("\n").filter(Boolean), riskFlags: [], unsure: false, unsureReason: null, model: null } : null),
        score: n(t.score),
        minScore: n(g.min_score) ?? n(c?.min_score_used),
        inputs: inputsOf(g),
        checks: Array.isArray(g.checks) ? g.checks : [],
        size: sizeOf(g),
        plannedExit: `${t.planned_exit_mode === "close" ? "Sell at the close" : "Sell at the open"} of ${t.planned_exit_date}, or earlier on a ${cfg.stop_pct}% stop, a ${cfg.take_profit_pct}% take-profit or adverse news (conditions version ${t.config_version}).`,
        outcome: (t.dry_run ? "Dry run: no order was sent. " : "") + out.text,
        outcomeKind: out.kind,
        rejectReason: null,
        stage: "gate",
      });
    }
    for (const c of topRejected) {
      const nw = nById.get(c.news_item_id);
      const g = c.gate ?? {};
      records.push({
        kind: "rejected",
        id: String(c.id),
        ticker: String(c.ticker),
        tradeDate: String(c.trade_date),
        headline: nw?.headline ?? null,
        url: nw?.url ?? null,
        publishedAt: nw?.published_at ? toIso(nw.published_at) : null,
        source: sName.get(c.source_id ?? nw?.source_id) ?? c.source_id ?? null,
        ai: aiOf(c.analysis, c.model),
        score: n(c.score),
        minScore: n(g.min_score) ?? n(c.min_score_used),
        inputs: inputsOf(g),
        checks: Array.isArray(g.checks) ? g.checks : [],
        size: null,
        plannedExit: null,
        outcome: c.status === "unsure" ? "Not traded: the model was unsure, and unsure ideas are never acted on." : c.status === "error" ? "Not traded: the model output was rejected (error), so nothing was acted on." : "Not traded: at least one rule failed.",
        outcomeKind: "neutral",
        rejectReason: scrub(c.reject_reason, 300),
        stage: c.stage ?? null,
      });
    }
    for (const rec of records) {
      const chk = rec.checks.find((c) => c.name === "expected_reaction");
      if (rec.ai && rec.ai.expectedReaction == null && chk) rec.ai.expectedReaction = chk.pass;
    }
    const days = [...new Set(records.map((r) => r.tradeDate))].sort().reverse();
    const sum = await summary(s, cfg);
    const configs = await s.select("config_versions", { order: { col: "version", asc: false }, limit: 100 });
    const emails = await s.select("emails", { eq: { verified: true }, order: { col: "created_at", asc: false }, limit: 100 });
    const changes = configs.map((c) => ({
      version: Number(c.version),
      source: String(c.source),
      at: toIso(c.effective_from),
      note: scrub(c.note, 240),
      changes: c.patch && typeof c.patch === "object" ? Object.entries(c.patch).map(([k, v]) => ({ key: k, from: JSON.stringify((c.before ?? {})[k] ?? null), to: JSON.stringify(v) })) : [],
    }));
    const emailOutcomes = emails.map((e) => ({ id: String(e.id), at: toIso(e.received_at ?? e.created_at), subject: scrub(e.subject, 160), status: String(e.status), outcome: scrub(e.outcome, 300), version: n(e.config_version) }));
    return {
      progress: { completed: sum.completed, required: sum.required, daysLeft: sum.daysLeft, open: sum.openCount, pilotEnd: sum.pilotEnd },
      changes,
      emailOutcomes,
      records,
      days,
      cfg: { min_score: cfg.min_score, max_position_pct: cfg.max_position_pct, cash_reserve_pct: cfg.cash_reserve_pct, max_hold_days: cfg.max_hold_days, max_new_entries_per_day: cfg.max_new_entries_per_day, stop_pct: cfg.stop_pct, take_profit_pct: cfg.take_profit_pct, min_materiality: cfg.min_materiality, version },
      band: { minPct: band.minPct, maxPct: band.maxPct },
      tradeCount: trades.filter((t) => !t.dry_run).length,
      rejectedCount: rejectedAll.length,
    };
  });
}
export type DecisionsData = Extract<Awaited<ReturnType<typeof loadDecisions>>, { ok: true }>["data"];

// ---------------------------------------------------------------- Sources and learning
export async function loadSources() {
  return load(async (s: Store) => {
    const sources = await s.select("sources", { order: { col: "trust", asc: false }, limit: 50 });
    const events = await s.select("event_type_stats", { order: { col: "trust", asc: false }, limit: 100 });
    const history = await s.select("trust_history", { order: { col: "created_at", asc: false }, limit: 500 });
    const loop = await s.getState<{ status: string; detail: string }>("loop_health");
    const [latest] = await s.select("candidates", { order: { col: "trade_date", asc: false }, limit: 1 });
    const day: string | null = latest?.trade_date ?? null;
    const cands = day ? await s.select("candidates", { eq: { trade_date: day }, limit: 5000 }) : [];
    const per = new Map<string, { total: number; screened: number; scored: number; accepted: number }>();
    for (const c of cands) {
      const k = String(c.source_id ?? "unknown");
      const p = per.get(k) ?? { total: 0, screened: 0, scored: 0, accepted: 0 };
      p.total++;
      if (c.status !== "prefilter_rejected") p.screened++;
      if (n(c.score) != null) p.scored++;
      if (c.status === "accepted") p.accepted++;
      per.set(k, p);
    }
    return {
      sources: sources.map((x) => ({ id: String(x.id), name: String(x.name), kind: String(x.kind), prior: Number(x.prior_trust), trust: Number(x.trust), n: Number(x.n), wins: Number(x.wins), enabled: !!x.enabled, fetchStatus: x.last_fetch_status ?? null, fetchAt: x.last_fetch_at ? toIso(x.last_fetch_at) : null, fetchNote: scrub(x.last_fetch_note, 160), today: per.get(String(x.id)) ?? null })),
      events: events.map((e) => ({ type: String(e.event_type), prior: Number(e.prior_trust), trust: Number(e.trust), n: Number(e.n), wins: Number(e.wins) })),
      history: history.map((h) => ({ id: String(h.id), at: toIso(h.created_at), kind: String(h.entity_kind), entity: String(h.entity_id), before: Number(h.before), after: Number(h.after), win: h.win == null ? null : !!h.win, excess: n(h.excess_return_pct) })),
      loop: loop ?? null,
      day,
    };
  });
}
export type SourcesData = Extract<Awaited<ReturnType<typeof loadSources>>, { ok: true }>["data"];
