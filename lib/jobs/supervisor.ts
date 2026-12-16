import { etMinutes } from "../time";
import { JobContext, JobResult, loadCalendar, logEvent, tradeDate } from "./context";

/**
 * Supervisor: the self-repair layer. Recovery is layered:
 *   1. the primary Vercel cron for each job,
 *   2. GitHub backup slots and the Vercel handler's self-continuation,
 *   3. this supervisor, fired many times a day by BOTH Vercel (one cron per hour, 12-23 UTC) and GitHub (every 30 min).
 * Each firing checks what should have happened by now (New York time) and re-runs whatever is missing, failed or
 * half-done, inside that job's own window. Every job is idempotent, so re-running a finished job does nothing.
 *   4. a stop rule: after MAX_ATTEMPTS failed attempts on one job in a day the supervisor stops retrying it (no loops,
 *      no runaway cost), records "needs attention", and the evening report and the dashboard show it.
 * It never widens a window: buys still only go out 07:00-09:27 ET, exits only while the market is open.
 */
export const MAX_ATTEMPTS = 4;

type Runner = (job: string) => Promise<JobResult>;

interface Want {
  job: string;
  why: string;
}

export async function supervisorJob(ctx: JobContext, run: Runner): Promise<JobResult> {
  const d = tradeDate(ctx);
  const m = etMinutes(ctx.now());
  const cal = await loadCalendar(ctx);
  const out: { job: string; status: string; why: string }[] = [];

  // Karthik's email is read on every firing, trading day or not (its own 10-minute key makes repeats free).
  const mp = await safeRun(run, "mail-poll");
  out.push({ job: "mail-poll", status: mp.status, why: "every firing" });

  if (!cal.isTradingDay(d)) return { job: "supervisor", run_key: `supervisor:${d}`, status: "ok", done: true, summary: { note: "not a US trading day", actions: out } };

  const status = async (key: string) => (await ctx.store.select("job_runs", { eq: { run_key: key } }))[0]?.status as string | undefined;
  const attemptsKey = `supervisor_attempts:${d}`;
  const attempts = (await ctx.store.getState<Record<string, number>>(attemptsKey)) ?? {};
  let unfinished = false;

  // Checks run in pipeline order and each one re-reads the latest status, so a decide repaired a moment ago
  // is seen by the report check that follows.
  const checks: (() => Promise<Want | null>)[] = [
    async () => {
      const s = await status(`decide:${d}`);
      return m >= 7 * 60 && m < 9 * 60 + 30 && s !== "ok" ? { job: "decide", why: s ? `decide is ${s}` : "decide has not run" } : null;
    },
    async () => {
      const dec = await status(`decide:${d}`);
      const s = await status(`report:${d}`);
      return m >= 7 * 60 && m < 9 * 60 + 30 && s !== "ok" && (dec === "ok" || m >= 9 * 60) ? { job: "report", why: s ? `report is ${s}` : "report not sent" } : null;
    },
    async () => {
      const s = await status(`after-open:${d}`);
      return m >= 9 * 60 + 35 && m < 16 * 60 && s !== "ok" ? { job: "after-open", why: s ? `after-open is ${s}` : "after-open has not run" } : null;
    },
    async () => {
      if (m < 14 * 60 || m >= 15 * 60 + 50) return null;
      // Sell anything due today that has no exit sent yet. final-flatten itself re-checks what is due.
      const due = (await ctx.store.select("trades", { eq: { status: "open" } })).filter((t) => t.planned_exit_date && t.planned_exit_date <= d);
      return due.length ? { job: "final-flatten", why: `${due.length} position(s) due to be sold today` } : null;
    },
    async () => {
      const s = await status(`settle:${d}`);
      return m >= 16 * 60 && s !== "ok" ? { job: "settle", why: s ? `settle is ${s}` : "settle has not run" } : null;
    },
  ];

  for (const check of checks) {
    const w = await check();
    if (!w) continue;
    if ((attempts[w.job] ?? 0) >= MAX_ATTEMPTS) {
      out.push({ job: w.job, status: "needs attention", why: `${w.why}; stopped after ${MAX_ATTEMPTS} failed attempts` });
      await logEvent(ctx, { job: w.job, step: "needs_attention", level: "error", output: `${w.why}; the supervisor stopped retrying after ${MAX_ATTEMPTS} failed attempts today` });
      continue;
    }
    const r = await safeRun(run, w.job);
    out.push({ job: w.job, status: r.status, why: w.why });
    if (r.status === "failed") {
      attempts[w.job] = (attempts[w.job] ?? 0) + 1;
      await ctx.store.setState(attemptsKey, attempts);
      await logEvent(ctx, { job: w.job, step: "self_repair", level: "warn", output: `re-run by the supervisor (${w.why}) failed, attempt ${attempts[w.job]} of ${MAX_ATTEMPTS}: ${String(r.error ?? "").slice(0, 160)}` });
    } else if (r.status === "ok" || r.status === "partial") {
      await logEvent(ctx, { job: w.job, step: "self_repair", output: `re-run by the supervisor (${w.why}): ${r.status}` });
    }
    if (r.done === false) {
      unfinished = true;
      break; // a half-done step (e.g. decide mid-way) must finish before later steps; the next call continues it
    }
  }
  return { job: "supervisor", run_key: `supervisor:${d}`, status: "ok", done: !unfinished, summary: { etMinutes: m, actions: out } };
}

/** A crash in one job never stops the supervisor from checking the others. */
async function safeRun(run: Runner, job: string): Promise<JobResult> {
  try {
    return await run(job);
  } catch (e: any) {
    return { job, run_key: `${job}:crash`, status: "failed", done: true, summary: {}, error: String(e?.message ?? e).slice(0, 200) };
  }
}
