import { STARTING_EQUITY, isDryRun } from "../config";
import { renderSubject } from "../email/format";
import { Row } from "../store/types";
import { etMinutes, fmtIST } from "../time";
import { JobContext, JobResult, llmSpend, loadCalendar, loadConfig, loadContract, logEvent, markSkipped, runOnce, tradeDate, outsideWindow } from "./context";
import { sendTracked } from "./mail";

const usd = (n: number | null | undefined) => (n == null || !Number.isFinite(Number(n)) ? "-" : `$${Number(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
const pct = (n: number | null | undefined) => (n == null || !Number.isFinite(Number(n)) ? "-" : `${Number(n) >= 0 ? "+" : ""}${Number(n).toFixed(2)}%`);

/** Plain-language rejection category for the "not done and why" section. */
/** Plain-words category for a recorded rejection reason. Ordered: the first match wins, most specific first. */
const CATEGORIES: [RegExp, string][] = [
  [/injection/, "possible prompt injection (ignored)"],
  [/spend kill|llm halted/, "model spend limit reached (not scored)"],
  [/daily (llm item|thesis) cap/, "daily model-call cap reached (not scored)"],
  [/llm unavailable|model output rejected/, "model call failed (not scored)"],
  [/not scored before the order window|order window/, "order window passed"],
  [/unsure/, "model unsure (not acted on)"],
  [/model analysed|ticker mismatch/, "article was about a different company"],
  [/broker refused/, "broker refused the order"],
  [/pre-order check|cash floor|cap at order|size/, "position or cash limit"],
  [/halt/, "new entries halted"],
  [/no market data/, "no market data for the ticker"],
  [/common stock|tradable/, "not a tradable US common stock"],
  [/price .* below|min_price/, "share price below $5"],
  [/liquidity|dollar volume/, "not liquid enough"],
  [/chase|move since news|not_chased/, "already moved too much (no chasing)"],
  [/stale|cutoff|too old|fresh/, "news too old"],
  [/specific/, "not one specific event"],
  [/bullish|direction/, "not bullish (long only)"],
  [/materiality/, "not a big enough surprise"],
  [/expected.reaction/, "no price reaction expected"],
  [/score/, "score below threshold"],
  [/already held/, "already held"],
  [/blocklist|blocked|allowlist/, "excluded by your conditions"],
  [/source_trust|trust floor/, "source not trusted enough"],
];
export function category(reason: string | null): string {
  const r = (reason ?? "").toLowerCase();
  for (const [re, label] of CATEGORIES) if (re.test(r)) return label;
  return "other rule";
}

/** Build the evening report ONLY from stored facts (recorded outcomes, not intent). */
export async function composeReport(ctx: JobContext, d: string): Promise<{ body: string; quiet: boolean }> {
  const s = ctx.store;
  const { cfg, version } = await loadConfig(ctx);
  const dry = isDryRun(ctx.env, d);
  const trades = await s.select("trades", { eq: { dry_run: dry } });
  const since = new Date(ctx.now().getTime() - 26 * 3_600_000).toISOString();
  const queuedBuys = trades.filter((t) => t.entry_date === d && t.status === "entry_submitted");
  const refusedBuys = trades.filter((t) => t.entry_date === d && ["rejected", "not_filled"].includes(t.status));
  const queuedSells = trades.filter((t) => t.status === "exit_submitted");
  const closedRecently = trades.filter((t) => t.status === "closed" && t.exit_filled_at && t.exit_filled_at >= since);
  const open = trades.filter((t) => t.status === "open");
  const notFilled = trades.filter((t) => t.status === "not_filled" && t.updated_at >= since);
  const completed = trades.filter((t) => t.status === "closed");
  const snaps = await s.select("equity_snapshots", { order: { col: "taken_at", asc: false }, limit: 50 });
  const last = snaps.find((x) => x.label !== "baseline");
  const base = snaps.find((x) => x.label === "baseline") ?? (await s.select("equity_snapshots", { eq: { label: "baseline" } }))[0];
  const ret = last ? ((Number(last.equity) - STARTING_EQUITY) / STARTING_EQUITY) * 100 : null;
  const spyRet = last?.spy_price && base?.spy_price ? ((Number(last.spy_price) - Number(base.spy_price)) / Number(base.spy_price)) * 100 : null;
  const cands = await s.select("candidates", { eq: { trade_date: d }, limit: 5000 });
  const decideRun = (await s.select("job_runs", { eq: { run_key: `decide:${d}` } }))[0];
  const sources = await s.select("sources");
  const emails = await s.select("emails", { gte: { created_at: since }, order: { col: "created_at", asc: true } });
  const cfgChanges = await s.select("config_versions", { gte: { created_at: since }, order: { col: "version", asc: true } });
  const spendToday = await llmSpend(ctx, d);
  const cal = await loadCalendar(ctx);
  const prevDay = cal.previous(d);
  const spendPrev = prevDay ? await llmSpend(ctx, prevDay) : 0;
  const jobs = await s.select("job_runs", { order: { col: "started_at", asc: false }, limit: 60 });
  const breaches = (await s.getState<{ breaches: string[]; warnings?: string[] }>("reconciler_breaches")) ?? { breaches: [] };
  const quiet = queuedBuys.length === 0;

  const L: string[] = [];
  L.push(`Anchorline Capital paper-trading pilot. Evening report for ${d} (US trading day). Paper money, not investment advice.`);
  if (dry) L.push("DRY RUN: no orders were sent to the broker today.");
  L.push("");
  L.push("Summary");
  if (last?.taken_at) L.push(`Portfolio ${usd(last.equity)} (${pct(ret)} vs $100,000; SPY ${pct(spyRet)} over the same period). Cash ${((Number(last.cash) / Number(last.equity)) * 100).toFixed(1)}%. Figures as of ${fmtIST(last.taken_at)}.`);
  else L.push("Portfolio not measured yet: the first snapshot is taken after the first open. Starting value $100,000.");
  L.push(`Completed trades: ${completed.length} of ${cfg.required_completed_trades}. Open positions: ${open.length}.`);
  const decided = decideRun?.status === "ok" || decideRun?.status === "skipped";
  L.push(!quiet ? `${queuedBuys.length} buy order(s) queued for today's open.` : decided ? "Quiet day: no buy orders were queued for today's open." : "No buy orders recorded: today's decision job has not finished.");
  if (!decideRun || decideRun.status !== "ok") L.push(`Warning: today's decision job status is ${decideRun?.status ?? "NOT RUN"}${decideRun?.error ? ` (${decideRun.error})` : ""}.`);
  L.push("");
  L.push("Bought");
  if (!queuedBuys.length) L.push("Nothing.");
  for (const t of queuedBuys) L.push(`- QUEUED, not yet filled: buy ${t.target_qty} ${t.ticker} at today's open. Why: ${t.headline} (${t.source_id}, ${t.source_url}). Score ${Number(t.score).toFixed(3)}. Plan: sell at the ${t.planned_exit_mode} of ${t.planned_exit_date}, stop -${cfg.stop_pct}%, take-profit +${cfg.take_profit_pct}%.`);
  for (const t of refusedBuys) L.push(`- NOT bought: ${t.ticker}, the order was ${t.status === "not_filled" ? "not filled" : "refused by the broker"}.`);
  L.push("");
  L.push("Sold");
  if (!queuedSells.length && !closedRecently.length) L.push("Nothing.");
  for (const t of queuedSells) L.push(`- QUEUED, not yet filled: sell ${t.qty} ${t.ticker} (${t.exit_reason ?? "exit"}).`);
  for (const t of closedRecently) L.push(`- Sold ${t.ticker} at ${usd(t.exit_price)} (${t.exit_reason}). Result ${usd(t.pnl_usd)} (${pct(t.return_pct)}; SPY ${pct(t.spy_return_pct)}; vs SPY ${pct(t.excess_return_pct)}).`);
  L.push("");
  L.push("Earlier trades");
  if (!open.length && !notFilled.length) L.push("No open positions.");
  for (const t of open) L.push(`- Holding ${t.qty} ${t.ticker}, bought at ${usd(t.entry_price)} on ${t.entry_date}. Planned exit: ${t.planned_exit_mode} of ${t.planned_exit_date}.`);
  for (const t of notFilled) L.push(`- ${t.ticker}: entry order was not filled, nothing was bought.`);
  L.push("");
  L.push("Not done and why");
  const rejected = cands.filter((c) => ["rejected", "prefilter_rejected", "unsure", "error"].includes(c.status));
  const counts = new Map<string, number>();
  for (const c of rejected) counts.set(category(c.reject_reason), (counts.get(category(c.reject_reason)) ?? 0) + 1);
  L.push(`${cands.length} news-and-ticker candidates were checked today; ${cands.filter((c) => c.status === "accepted").length} passed every rule.`);
  for (const [k, v] of [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6)) L.push(`- ${v} x ${k}`);
  if (quiet) L.push("Nothing was bought because no news item passed every rule. A trade without a good reason is worse than no trade.");
  for (const src of sources) if (["error", "skipped", "empty"].includes(src.last_fetch_status)) L.push(`- Feed ${src.name}: ${src.last_fetch_status.toUpperCase()} at ${fmtIST(src.last_fetch_at)} (${src.last_fetch_note ?? ""}).`);
  for (const b of breaches.breaches ?? []) L.push(`- HALT: ${b}`);
  L.push("");
  L.push("Conditions and emails");
  L.push(`Conditions version ${version}: max position ${cfg.max_position_pct}%, cash reserve ${cfg.cash_reserve_pct}%, max hold ${cfg.max_hold_days} days, min score ${cfg.min_score}, stop ${cfg.stop_pct}%, take-profit ${cfg.take_profit_pct}%${cfg.halt_new_entries ? ", NEW ENTRIES HALTED" : ""}${cfg.flatten_all ? ", FLATTEN ALL" : ""}.`);
  for (const c of cfgChanges.filter((x) => x.source === "email")) L.push(`- Applied version ${c.version}: ${c.note ?? ""} (${JSON.stringify(c.patch)}).`);
  const verified = emails.filter((e) => e.verified);
  const other = emails.filter((e) => !e.verified);
  for (const e of verified) L.push(`- Your email "${e.subject}": ${e.outcome ?? e.status}`);
  if (!verified.length) L.push("- No emails from you in the last day.");
  L.push(`Other emails (ignored): ${other.length ? "" : "none."}`);
  const OTHER_SHOWN = 5; // a flood of spam must never push the report past its word limit
  for (const e of other.slice(-OTHER_SHOWN)) L.push(`- From ${e.from_addr ?? "unknown"}, "${(e.subject ?? "").slice(0, 80)}": ignored, never acted on.`);
  if (other.length > OTHER_SHOWN) L.push(`- ${other.length - OTHER_SHOWN} more ignored emails (oldest not listed); all are stored and none was acted on.`);
  L.push("");
  L.push("Costs");
  L.push(`Model spend today ${usd(spendToday)} (yesterday ${usd(spendPrev)}). Alert at ${usd(cfg.daily_llm_alert_usd)}, kill at ${usd(cfg.daily_llm_kill_usd)}. Data and hosting: $0.00 (free tiers).`);
  L.push("");
  L.push("System health");
  const latest = new Map<string, Row>();
  for (const j of jobs) if (!latest.has(j.job)) latest.set(j.job, j);
  for (const [name, j] of latest) L.push(`- ${name}: ${j.status} at ${fmtIST(j.started_at)}${j.error ? ` (${String(j.error).slice(0, 120)})` : ""}`);
  // Feedback on the system itself: what the supervisor repaired since the last report, and anything it gave up on.
  const ops = (await s.select("events", { gte: { created_at: since }, order: { col: "created_at", asc: true }, limit: 500 })).filter((e) => e.step === "self_repair" || e.step === "needs_attention");
  const repaired = [...new Set(ops.filter((e) => e.step === "self_repair" && !/failed/.test(String(e.output))).map((e) => e.job))];
  const attention = [...new Set(ops.filter((e) => e.step === "needs_attention").map((e) => e.job))];
  L.push(repaired.length ? `- Self-repair: re-ran ${repaired.join(", ")} after a missed or failed run.` : "- Self-repair: nothing needed re-running.");
  if (attention.length) L.push(`- Needs attention: ${attention.join(", ")} kept failing; retries stopped for today.`);
  if (ctx.env.DASHBOARD_URL) L.push(`Dashboard: ${ctx.env.DASHBOARD_URL}/karthik`);
  L.push("");
  L.push("Paper money, not investment advice.");
  return { body: L.join("\n"), quiet };
}

export async function reportJob(ctx: JobContext): Promise<JobResult> {
  const d = tradeDate(ctx);
  const cal = await loadCalendar(ctx);
  if (!cal.isTradingDay(d)) return markSkipped(ctx, "report", `report:${d}`, "not a US trading day");
  const late = await outsideWindow(ctx, "report");
  if (late) return late;
  // Report on today's decision: wait for decide to finish, except from 09:00 ET, when the backup report goes out
  // anyway and says the decision job has not finished (sent before the 09:30 ET open).
  const [dec] = await ctx.store.select("job_runs", { eq: { run_key: `decide:${d}` } });
  if (dec?.status !== "ok" && etMinutes(ctx.now()) < 9 * 60) return { job: "report", run_key: `report:${d}`, status: "skipped", done: true, summary: { reason: "waiting for today's decision job to finish" } };
  return runOnce(ctx, "report", `report:${d}`, async () => {
    const { contract } = await loadContract(ctx);
    const { body, quiet } = await composeReport(ctx, d);
    const subject = renderSubject(contract.report_subject_template, d);
    const r = await sendTracked(ctx, "report", `report:${d}`, subject, body, contract, subject);
    await logEvent(ctx, { job: "report", step: "report", output: `${r.status}${r.errors.length ? ": " + r.errors.join("; ") : ""}`, input_summary: subject });
    if (r.status === "failed" || r.status === "blocked") throw new Error(`report not sent: ${r.errors.join("; ") || "send failed"}`);
    return { done: true, summary: { status: r.status, quiet, subject } };
  });
}
