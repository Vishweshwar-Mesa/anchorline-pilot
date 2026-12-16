import { PilotConfig, STARTING_EQUITY, isDryRun } from "../config";
import { BrokerOrder } from "../broker/types";
import { reconcile } from "../risk/reconcile";
import { Row } from "../store/types";
import { TradingCalendar, etMinutes } from "../time";
import { loopHealth, updateTrust } from "../trust";
import { JobContext, JobResult, loadCalendar, loadConfig, logEvent, markSkipped, runOnce, tradeDate, outsideWindow } from "./context";
import { cancelProtective, clientOrderId, refreshOrder, submitTracked } from "./orders";

const DEAD = ["canceled", "expired", "rejected"];

/** Entry orders -> open / not_filled. A rejected or unfilled order is NEVER recorded as a position. */
async function syncEntryOrders(ctx: JobContext, job: string, finalCheck: boolean) {
  const out: string[] = [];
  for (const t of await ctx.store.select("trades", { eq: { status: "entry_submitted", dry_run: false } })) {
    const [o] = await ctx.store.select("orders", { eq: { trade_id: t.id, purpose: "entry" } });
    if (!o) continue;
    const b = await refreshOrder(ctx, o);
    if (!b) continue;
    if (b.status === "filled" || (b.filled_qty > 0 && (DEAD.includes(b.status) || finalCheck))) {
      await ctx.store.update("trades", { id: t.id }, { status: "open", qty: b.filled_qty, entry_price: b.filled_avg_price, entry_filled_at: b.filled_at, needs_oco: true, updated_at: ctx.now().toISOString() });
      out.push(`${t.ticker}: bought ${b.filled_qty} at $${Number(b.filled_avg_price).toFixed(2)}`);
    } else if (DEAD.includes(b.status) && b.filled_qty === 0) {
      await ctx.store.update("trades", { id: t.id }, { status: "not_filled", exit_reason: `entry order ${b.status}`, updated_at: ctx.now().toISOString() });
      out.push(`${t.ticker}: entry order ${b.status}, nothing bought`);
      await logEvent(ctx, { job, step: "entry_not_filled", level: "warn", input_summary: t.ticker, output: `order ${b.status}` });
    }
  }
  return out;
}

/** Server-side protective OCO (GTC) for every filled position that lacks one. */
async function placeProtection(ctx: JobContext, job: string, cfg: PilotConfig, dry: boolean) {
  const out: string[] = [];
  const positions = await ctx.broker!.positions();
  for (const t of await ctx.store.select("trades", { eq: { status: "open", needs_oco: true, dry_run: false } })) {
    const pos = positions.find((p) => p.symbol === t.ticker);
    if (!pos || pos.qty < 1) continue;
    const entry = Number(t.entry_price);
    const n = (await ctx.store.select("orders", { eq: { trade_id: t.id, purpose: "oco" } })).length + 1;
    const tp = Math.round(entry * (1 + cfg.take_profit_pct / 100) * 100) / 100;
    const sp = Math.round(entry * (1 - cfg.stop_pct / 100) * 100) / 100;
    const r = await submitTracked(ctx, job, t, { symbol: t.ticker, qty: Math.floor(pos.qty), side: "sell", type: "limit", time_in_force: "gtc", order_class: "oco", take_profit: { limit_price: tp }, stop_loss: { stop_price: sp }, client_order_id: clientOrderId(t.id, "oco", n) }, "oco", dry);
    if (r.status !== "error") await ctx.store.update("trades", { id: t.id }, { needs_oco: false, qty: Math.floor(pos.qty), updated_at: ctx.now().toISOString() });
    out.push(`${t.ticker}: stop $${sp} / take-profit $${tp} for ${Math.floor(pos.qty)} shares -> ${r.status}`);
  }
  return out;
}

function legFilled(o: BrokerOrder | null): BrokerOrder | null {
  if (!o) return null;
  return [o, ...(o.legs ?? [])].find((l) => l.status === "filled") ?? null;
}

/** Close trades whose exit (exit order, trim to zero, or OCO leg) has filled. Uses Alpaca fills as truth. */
async function syncExits(ctx: JobContext, job: string) {
  const out: string[] = [];
  const positions = await ctx.broker!.positions();
  for (const t of await ctx.store.select("trades", { in: { col: "status", values: ["open", "exit_submitted"] } })) {
    if (t.dry_run) continue;
    const orders = await ctx.store.select("orders", { eq: { trade_id: t.id } });
    let exitFill: { price: number; at: string; reason: string } | null = null;
    for (const o of orders.filter((x) => ["exit", "trim", "oco"].includes(x.purpose))) {
      const b = await refreshOrder(ctx, o);
      if (o.purpose === "oco") {
        const f = legFilled(b);
        if (f) {
          // record the stop leg's fill too (refreshOrder only stored the parent)
          await ctx.store.insertIgnore("fills", { order_id: o.id, trade_id: t.id, side: "sell", qty: f.filled_qty, price: f.filled_avg_price, filled_at: f.filled_at ?? ctx.now().toISOString() }, "order_id");
          exitFill = { price: Number(f.filled_avg_price), at: f.filled_at ?? ctx.now().toISOString(), reason: f.id === b!.id ? "take_profit" : "stop" };
        }
      } else if (o.purpose === "exit" && b?.status === "filled") exitFill = { price: Number(b.filled_avg_price), at: b.filled_at ?? ctx.now().toISOString(), reason: t.exit_reason ?? "time" };
    }
    const pos = positions.find((p) => p.symbol === t.ticker);
    if (exitFill && (!pos || pos.qty < 1)) {
      await closeTrade(ctx, job, t, exitFill);
      out.push(`${t.ticker}: closed (${exitFill.reason}) at $${exitFill.price.toFixed(2)}`);
    } else if (t.status === "exit_submitted") {
      const ex = orders.filter((x) => x.purpose === "exit");
      const last = ex[ex.length - 1];
      if (last && DEAD.includes(last.status)) {
        await ctx.store.update("trades", { id: t.id }, { status: "open", needs_oco: true, updated_at: ctx.now().toISOString() });
        out.push(`${t.ticker}: exit order ${last.status}; still held, will retry and re-protect`);
        await logEvent(ctx, { job, step: "exit_not_filled", level: "warn", input_summary: t.ticker, output: last.status });
      }
    }
  }
  return out;
}

export async function closeTrade(ctx: JobContext, job: string, t: Row, exit: { price: number; at: string; reason: string }) {
  const fills = await ctx.store.select("fills", { eq: { trade_id: t.id } });
  const buys = fills.filter((f) => f.side === "buy");
  const sells = fills.filter((f) => f.side === "sell");
  const cost = buys.reduce((s, f) => s + Number(f.qty) * Number(f.price), 0) || Number(t.entry_price) * Number(t.qty);
  const proceeds = sells.reduce((s, f) => s + Number(f.qty) * Number(f.price), 0) || exit.price * Number(t.qty);
  const pnl = proceeds - cost;
  const ret = cost > 0 ? (pnl / cost) * 100 : 0;
  let spy: number | null = null;
  try {
    const a = await ctx.broker!.priceAt("SPY", t.entry_filled_at ?? t.created_at);
    const b = await ctx.broker!.priceAt("SPY", exit.at);
    if (a && b) spy = ((b - a) / a) * 100;
  } catch {
    spy = null;
  }
  await ctx.store.update("trades", { id: t.id }, {
    status: "closed",
    exit_price: exit.price,
    exit_filled_at: exit.at,
    exit_reason: t.exit_reason && t.status === "exit_submitted" ? t.exit_reason : exit.reason,
    pnl_usd: Math.round(pnl * 100) / 100,
    return_pct: Math.round(ret * 10_000) / 10_000,
    spy_return_pct: spy == null ? null : Math.round(spy * 10_000) / 10_000,
    excess_return_pct: spy == null ? null : Math.round((ret - spy) * 10_000) / 10_000,
    updated_at: ctx.now().toISOString(),
  });
  await logEvent(ctx, { job, step: "trade_closed", input_summary: `${t.ticker} ${t.id}`, output: `pnl $${pnl.toFixed(2)} (${ret.toFixed(2)}%), SPY ${spy == null ? "unknown" : spy.toFixed(2) + "%"}` });
}

/** Learning loop: each closed, not-yet-learned trade updates its source and event type. */
export async function learn(ctx: JobContext, job: string) {
  const out: string[] = [];
  const todo = await ctx.store.select("trades", { eq: { status: "closed", learned: false, dry_run: false } });
  for (const t of todo) {
    if (t.excess_return_pct == null) {
      out.push(`${t.ticker}: no SPY comparison yet, learning deferred`);
      continue;
    }
    const ex = Number(t.excess_return_pct);
    for (const kind of ["source", "event_type"] as const) {
      const table = kind === "source" ? "sources" : "event_type_stats";
      const keyCol = kind === "source" ? "id" : "event_type";
      const keyVal = kind === "source" ? t.source_id : t.event_type ?? "other";
      const [s] = await ctx.store.select(table, { eq: { [keyCol]: keyVal } });
      if (!s) continue;
      const u = updateTrust({ prior: Number(s.prior_trust), trust: Number(s.trust), n: Number(s.n), wins: Number(s.wins) }, ex);
      await ctx.store.update(table, { [keyCol]: keyVal }, { trust: u.after, n: u.n, wins: u.wins, updated_at: ctx.now().toISOString() });
      await ctx.store.insert("trust_history", { entity_kind: kind, entity_id: keyVal, trade_id: t.id, before: u.before, after: u.after, n: u.n, wins: u.wins, win: u.win, excess_return_pct: ex, note: u.stepOk ? null : "STEP LIMIT EXCEEDED" });
      out.push(`${kind} ${keyVal}: ${u.before.toFixed(3)} -> ${u.after.toFixed(3)} (${u.win ? "win" : "loss"} vs SPY ${ex.toFixed(2)}%)`);
    }
    await ctx.store.update("trades", { id: t.id }, { learned: true });
  }
  const hist = await ctx.store.select("trust_history", { eq: { entity_kind: "source" } });
  const srcs = await ctx.store.select("sources");
  const health = loopHealth({
    closedTrades: (await ctx.store.select("trades", { eq: { status: "closed", dry_run: false } })).length,
    maxDriftFromPrior: Math.max(0, ...srcs.map((s) => Math.abs(Number(s.trust) - Number(s.prior_trust)))),
    maxSingleStep: Math.max(0, ...hist.map((h) => Math.abs(Number(h.after) - Number(h.before)))),
  });
  await ctx.store.setState("loop_health", health);
  if (out.length) await logEvent(ctx, { job, step: "learning", output: out.join(" | "), reasoning: health.detail });
  return { updates: out, health };
}

export async function snapshot(ctx: JobContext, d: string, label: string, cfg: PilotConfig, cal: TradingCalendar) {
  const account = await ctx.broker!.account();
  const positions = await ctx.broker!.positions();
  let spy: number | null = null;
  try {
    spy = (await ctx.broker!.snapshots(["SPY"]))["SPY"]?.latestPrice ?? null;
  } catch {
    spy = null;
  }
  await ctx.store.upsert("equity_snapshots", { trade_date: d, label, equity: account.equity, cash: account.cash, spy_price: spy, taken_at: ctx.now().toISOString() }, "trade_date,label");
  if (positions.length) await ctx.store.insert("positions_snapshots", positions.map((p) => ({ trade_date: d, ticker: p.symbol, qty: p.qty, market_value: p.market_value, avg_entry_price: p.avg_entry_price, pct_of_equity: account.equity > 0 ? Math.round((p.market_value / account.equity) * 10_000) / 100 : 0, taken_at: ctx.now().toISOString() })));
  // baseline: $100,000 and SPY close on the trading day before the pilot started
  const base = await ctx.store.select("equity_snapshots", { eq: { label: "baseline" } });
  if (!base.length) {
    const prev = cal.previous(ctx.env.PILOT_START);
    let spyBase: number | null = null;
    if (prev) {
      try {
        spyBase = (await ctx.broker!.dailyBars(["SPY"], prev, prev + "T23:59:00Z"))["SPY"]?.[0]?.c ?? null;
      } catch {
        spyBase = null;
      }
    }
    await ctx.store.upsert("equity_snapshots", { trade_date: prev ?? ctx.env.PILOT_START, label: "baseline", equity: STARTING_EQUITY, cash: STARTING_EQUITY, spy_price: spyBase }, "trade_date,label");
  }
  const open = await ctx.store.select("trades", { eq: { status: "open" } });
  const rec = reconcile({ account, positions, trades: open.map((t) => ({ id: t.id, ticker: t.ticker, entry_date: t.entry_date, qty: Number(t.qty), sector: t.gate_result?.sector ?? null, source_id: t.source_id })), cfg, cal, today: d });
  await ctx.store.setState("reconciler_breaches", { date: d, breaches: rec.breaches, warnings: rec.warnings, at: ctx.now().toISOString() });
  if (rec.breaches.length) await logEvent(ctx, { job: label, step: "reconciler_breach", level: "halt", output: rec.breaches.join("; "), reasoning: "hard-rule breach: new entries halted until clear" });
  return { equity: account.equity, cash: account.cash, spy, breaches: rec.breaches, warnings: rec.warnings };
}

// ---------------------------------------------------------------- jobs
export async function afterOpenJob(ctx: JobContext): Promise<JobResult> {
  const d = tradeDate(ctx);
  const cal = await loadCalendar(ctx);
  if (!cal.isTradingDay(d)) return markSkipped(ctx, "after-open", `after-open:${d}`, "not a US trading day");
  const late = await outsideWindow(ctx, "after-open");
  if (late) return late;
  return runOnce(ctx, "after-open", `after-open:${d}`, async () => {
    if (!ctx.broker) throw new Error(`broker unavailable: ${ctx.brokerError}`);
    const { cfg } = await loadConfig(ctx);
    const dry = isDryRun(ctx.env, d);
    const entries = await syncEntryOrders(ctx, "after-open", etMinutes(ctx.now()) >= 9 * 60 + 45);
    const exits = await syncExits(ctx, "after-open");
    const protection = await placeProtection(ctx, "after-open", cfg, dry);
    const snap = await snapshot(ctx, d, "after-open", cfg, cal);
    // done only when no entry is still waiting for its opening-auction fill
    const waiting = (await ctx.store.select("trades", { eq: { status: "entry_submitted", dry_run: false } })).length;
    return { done: waiting === 0 || etMinutes(ctx.now()) >= 10 * 60 + 30, summary: { entries, exits, protection, snapshot: snap, waiting } };
  });
}

export async function settleJob(ctx: JobContext): Promise<JobResult> {
  const d = tradeDate(ctx);
  const cal = await loadCalendar(ctx);
  if (!cal.isTradingDay(d)) return markSkipped(ctx, "settle", `settle:${d}`, "not a US trading day");
  const late = await outsideWindow(ctx, "settle");
  if (late) return late;
  return runOnce(ctx, "settle", `settle:${d}`, async () => {
    if (!ctx.broker) throw new Error(`broker unavailable: ${ctx.brokerError}`);
    const { cfg } = await loadConfig(ctx);
    const dry = isDryRun(ctx.env, d);
    const entries = await syncEntryOrders(ctx, "settle", true);
    const exits = await syncExits(ctx, "settle");
    const protection = await placeProtection(ctx, "settle", cfg, dry); // re-protect anything whose exit failed
    const learning = await learn(ctx, "settle");
    const snap = await snapshot(ctx, d, "settle", cfg, cal);
    return { done: true, summary: { entries, exits, protection, learning, snapshot: snap } };
  });
}

/**
 * Daily close exits: positions whose planned exit is at today's CLOSE (max_hold 1, or entries whose
 * hold would pass the pilot end) and, on the last pilot day or after flatten_all, every open position.
 * Sends a market day order while the market is open (no market-on-close: the paper account lapses auction orders).
 */
export async function finalFlattenJob(ctx: JobContext): Promise<JobResult> {
  const d = tradeDate(ctx);
  const cal = await loadCalendar(ctx);
  if (!cal.isTradingDay(d)) return markSkipped(ctx, "final-flatten", `final-flatten:${d}`, "not a US trading day");
  const slot = Math.floor(etMinutes(ctx.now()) / 20); // re-runnable in each 20-minute slot; orders stay idempotent
  return runOnce(ctx, "final-flatten", `final-flatten:${d}:${slot}`, async () => {
    if (!ctx.broker) throw new Error(`broker unavailable: ${ctx.brokerError}`);
    const { cfg } = await loadConfig(ctx);
    const dry = isDryRun(ctx.env, d);
    await syncEntryOrders(ctx, "final-flatten", true);
    await syncExits(ctx, "final-flatten");
    const lastDay = d >= ctx.env.PILOT_END || cfg.flatten_all || cfg.end_pilot_early;
    const etm = etMinutes(ctx.now());
    const tif = "day"; // market order while open (paper account does not reliably fill auction orders: see decide.ts)
    if (etm < 9 * 60 + 30 || etm >= 16 * 60) return { done: true, summary: { note: "market closed; nothing sent" } };
    const positions = await ctx.broker.positions();
    const out: string[] = [];
    let failures = 0;
    for (const t of await ctx.store.select("trades", { in: { col: "status", values: ["open", "exit_submitted"] } })) {
      if (t.dry_run !== dry) continue;
      // "open" exits that were missed (decide ran late or skipped) are caught here the same day, never carried over
      const due = lastDay || (t.planned_exit_mode === "close" && t.planned_exit_date <= d) || (t.planned_exit_mode === "open" && t.planned_exit_date <= d);
      if (!due) continue;
      const pos = positions.find((p) => p.symbol === t.ticker);
      if (!pos || pos.qty < 1) continue;
      const exits = await ctx.store.select("orders", { eq: { trade_id: t.id, purpose: "exit" } });
      if (exits.some((o) => !["canceled", "expired", "rejected", "error"].includes(o.status) && o.status !== "dry_run")) {
        out.push(`${t.ticker}: exit already working`);
        continue;
      }
      // One failing trade must never stop the others from being sold.
      try {
        const c = await cancelProtective(ctx, "final-flatten", t);
        if (!c.ok) {
          out.push(`${t.ticker}: protective order not confirmed cancelled${c.filledLeg ? " (it filled)" : ""}; exit not sent`);
          failures++;
          continue;
        }
        const r = await submitTracked(ctx, "final-flatten", t, { symbol: t.ticker, qty: Math.floor(pos.qty), side: "sell", type: "market", time_in_force: tif, client_order_id: clientOrderId(t.id, "exit", exits.length + 1) }, "exit", dry);
        if (r.status !== "error") await ctx.store.update("trades", { id: t.id }, { status: "exit_submitted", exit_reason: lastDay ? "final_flatten" : "time", updated_at: ctx.now().toISOString() });
        else failures++;
        out.push(`${t.ticker}: sell ${Math.floor(pos.qty)} ${tif} -> ${r.status}`);
      } catch (e) {
        failures++;
        out.push(`${t.ticker}: exit failed: ${String((e as Error).message ?? e).slice(0, 160)}`);
      }
    }
    await logEvent(ctx, { job: "final-flatten", step: "close_exits", output: out.join(" | ") || "nothing due" });
    // done=false when an exit failed: the route hops and runs this again (a new slot key), so a stuck position gets a second try.
    return { done: failures === 0, summary: { lastDay, tif, orders: out, failures } };
  });
}
