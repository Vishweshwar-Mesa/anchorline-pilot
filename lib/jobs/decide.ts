import { PilotConfig, isDryRun } from "../config";
import { Analysis, analyze } from "../llm/analyst";
import { ANALYST_PROMPT_VERSION } from "../../prompts/analyst.v1";
import { tickerFacts, moveSinceNews, TickerFacts } from "../market";
import { prefilterItem, tickerEvidence } from "../news/prefilter";
import { GateInput, PortfolioState, preOrderCheck, riskGate } from "../risk/gate";
import { plannedExit } from "../risk/hold";
import { evaluateKillSwitches } from "../risk/killswitch";
import { paceController } from "../risk/pace";
import { reconcile } from "../risk/reconcile";
import { computeScore } from "../scoring";
import { Row } from "../store/types";
import { TradingCalendar, etMinutes } from "../time";
import { JobContext, JobResult, llmSpend, loadCalendar, loadConfig, logEvent, markSkipped, metered, runOnce, timeLeft, tradeDate, outsideWindow } from "./context";
import { ingestOnce } from "./ingest";
import { cancelProtective, clientOrderId, refreshOrder, submitTracked } from "./orders";

type Phase = "ingest" | "candidates" | "triage" | "thesis" | "exits" | "entries" | "done";
interface DecideState {
  phase: Phase;
  cutoff?: string;
  prevCutoff?: string;
  summary: Record<string, any>;
}

const ENTRY_OPEN_MIN = 7 * 60; // 7:00 ET: earliest buy (pre-market prices and the morning news exist)
const OPG_CUTOFF_MIN = 9 * 60 + 27; // 9:27 ET: last moment to queue a buy for the open (no chasing intraday)
// Separate deadlines so a slow first pass cannot use up the full-analysis window.
const TRIAGE_STOP_MIN = 9 * 60 + 5; // first pass stops taking new items at 9:05 ET
const THESIS_STOP_MIN = 9 * 60 + 20; // full analysis stops at 9:20 ET; entries must be queued before 9:27 ET
const LIVE_TRADING_STATUSES = ["entry_submitted", "open", "exit_submitted"];

export async function decideJob(ctx: JobContext): Promise<JobResult> {
  const d = tradeDate(ctx);
  const cal = await loadCalendar(ctx);
  if (!cal.isTradingDay(d)) return markSkipped(ctx, "decide", `decide:${d}`, "not a US trading day");
  const late = await outsideWindow(ctx, "decide");
  if (late) return late;
  return runOnce(ctx, "decide", `decide:${d}`, async (rk) => {
    const t0 = Date.now();
    const { cfg, version } = await loadConfig(ctx);
    const key = `decide_state:${d}`;
    const st: DecideState = (await ctx.store.getState<DecideState>(key)) ?? { phase: "ingest", summary: {} };
    const save = () => ctx.store.setState(key, st);
    const enough = (ms = 8_000) => timeLeft(ctx, t0) > ms;

    while (st.phase !== "done" && enough()) {
      if (st.phase === "ingest") {
        const feeds = await ingestOnce(ctx, "decide");
        st.summary.feeds = feeds.map(({ items, ...o }) => o);
        st.cutoff = ctx.now().toISOString();
        st.prevCutoff = (await ctx.store.getState<string>("last_decide_cutoff")) ?? new Date(ctx.now().getTime() - cfg.max_news_age_hours * 3_600_000).toISOString();
        st.phase = "candidates";
      } else if (st.phase === "candidates") {
        st.summary.candidates = await buildCandidates(ctx, d, st, cfg, version);
        st.phase = "triage";
      } else if (st.phase === "triage") {
        const r = await scoreCandidates(ctx, d, cfg, "triage", t0);
        st.summary.triage = add(st.summary.triage, r);
        if (r.remaining === 0 || r.stopped) st.phase = "thesis";
      } else if (st.phase === "thesis") {
        const r = await scoreCandidates(ctx, d, cfg, "thesis", t0);
        st.summary.thesis = add(st.summary.thesis, r);
        if (r.remaining === 0 || r.stopped) st.phase = "exits";
      } else if (st.phase === "exits") {
        st.summary.exits = await planExits(ctx, d, cfg, cal);
        st.phase = "entries";
      } else if (st.phase === "entries") {
        st.summary.entries = await placeEntries(ctx, d, cfg, version, cal);
        await ctx.store.setState("last_decide_cutoff", st.cutoff);
        st.phase = "done";
      }
      await save();
    }
    await logEvent(ctx, { job: "decide", run_key: rk, step: `phase_${st.phase}`, output: JSON.stringify(st.summary).slice(0, 3500) });
    return { done: st.phase === "done", summary: { phase: st.phase, ...st.summary } };
  });
}

function add(a: any, b: any) {
  if (!a) return b;
  const o: any = { ...a };
  for (const [k, v] of Object.entries(b)) o[k] = typeof v === "number" && typeof a[k] === "number" && k !== "remaining" ? a[k] + v : v;
  return o;
}

// ---------------------------------------------------------------- candidates
async function heldTickers(ctx: JobContext): Promise<string[]> {
  const trades = await ctx.store.select("trades", { in: { col: "status", values: LIVE_TRADING_STATUSES } });
  return [...new Set(trades.map((t) => t.ticker))];
}

export async function buildCandidates(ctx: JobContext, d: string, st: DecideState, cfg: PilotConfig, version: number) {
  const prev = new Date(st.prevCutoff!);
  const cutoff = new Date(st.cutoff!);
  const items = (await ctx.store.select("news_items", { gte: { published_at: new Date(prev.getTime() - 3_600_000).toISOString() }, order: { col: "published_at", asc: true }, limit: 5000 })).filter((i) => new Date(i.published_at) <= cutoff);
  const sources = await ctx.store.select("sources");
  const trustOf = (id: string) => Number(sources.find((s) => s.id === id)?.trust ?? 0);
  const held = await heldTickers(ctx);

  // cross-source dedupe on normalised headline: keep the most trusted, then earliest copy
  const byHash = new Map<string, Row>();
  for (const it of items) {
    const cur = byHash.get(it.content_hash);
    if (!cur || trustOf(it.source_id) > trustOf(cur.source_id) || (trustOf(it.source_id) === trustOf(cur.source_id) && it.published_at < cur.published_at)) byHash.set(it.content_hash, it);
  }
  const stats = { items: items.length, unique: byHash.size, prefilter_rejected: 0, no_ticker: 0, candidates: 0, market_rejected: 0, injection: 0 };
  const rows: Row[] = [];
  for (const it of byHash.values()) {
    const v = prefilterItem({ ...(it as any), tickers: it.tickers ?? [] }, prev, ctx.now(), cfg.max_news_age_hours);
    if (!v.ok) {
      stats.prefilter_rejected++;
      if (!v.tickers.length && /ticker/.test(v.reason)) stats.no_ticker++;
      continue;
    }
    for (const t of v.tickers) {
      const isHeld = held.includes(t);
      rows.push({
        news_item_id: it.id,
        ticker: t,
        trade_date: d,
        source_id: it.source_id,
        status: v.injection ? "rejected" : "new",
        stage: v.injection ? "prefilter" : "market",
        reject_reason: v.injection ? `possible prompt injection in article (${v.reason}); untrusted text never acted on` : null,
        injection: v.injection,
        ticker_evidence: tickerEvidence({ tickers: it.tickers ?? [], headline: it.headline, summary: it.summary ?? "", body: it.body ?? "" }, t),
        is_held: isHeld,
        priority: trustOf(it.source_id) + (isHeld ? 1 : 0) + (cfg.source_blocklist.includes(it.source_id) ? -5 : 0),
        config_version: version,
      });
      if (v.injection) stats.injection++;
    }
  }
  const inserted = await ctx.store.insertIgnore("candidates", rows, "news_item_id,ticker,trade_date");
  stats.candidates = inserted.length;

  // market screen BEFORE any LLM spend: tradable common stock, price, liquidity, not chased
  const fresh = (await ctx.store.select("candidates", { eq: { trade_date: d, status: "new", stage: "market" }, limit: 5000 }));
  const tickers = [...new Set(fresh.map((c) => c.ticker))];
  let facts = new Map<string, TickerFacts>();
  try {
    facts = await tickerFacts(ctx, tickers, d);
  } catch (e: any) {
    await logEvent(ctx, { job: "decide", step: "market_data_error", level: "error", output: String(e?.message ?? e).slice(0, 300) });
  }
  const itemById = new Map(items.map((i) => [i.id, i]));
  for (const c of fresh) {
    const f = facts.get(c.ticker);
    const it = itemById.get(c.news_item_id);
    const move = f && it ? moveSinceNews(f, it.published_at) : null;
    let reason: string | null = null;
    if (!f) reason = "no market data for ticker";
    else if (!f.tradable) reason = "not tradable on Alpaca";
    else if (!f.common) reason = "not a US-listed common stock (ETF, fund, OTC or other)";
    else if (f.price == null || f.price < cfg.min_price) reason = `price ${f.price ?? "unknown"} below $${cfg.min_price}`;
    else if (f.adv20 == null || f.adv20 < cfg.min_adv_usd) reason = `20-day average dollar volume ${f.adv20 == null ? "unknown" : "$" + Math.round(f.adv20 / 1e6) + "M"} below $${cfg.min_adv_usd / 1e6}M`;
    // held tickers are still scored (adverse-news check) even if a screen fails
    if (reason && !c.is_held) {
      stats.market_rejected++;
      await ctx.store.update("candidates", { id: c.id }, { status: "prefilter_rejected", reject_reason: reason, preopen_move_pct: move, updated_at: ctx.now().toISOString() });
    } else {
      await ctx.store.update("candidates", { id: c.id }, { stage: "triage", preopen_move_pct: move, updated_at: ctx.now().toISOString() });
    }
  }
  return stats;
}

// ---------------------------------------------------------------- LLM scoring
async function scoreCandidates(ctx: JobContext, d: string, cfg: PilotConfig, kind: "triage" | "thesis", t0: number) {
  const llm = metered(ctx, "decide", cfg, d);
  const r = { scored: 0, errors: 0, unsure: 0, remaining: 0, stopped: false, note: "" };
  const sources = await ctx.store.select("sources");
  const events = await ctx.store.select("event_type_stats");
  let todo: Row[];
  if (kind === "triage") {
    todo = (await ctx.store.select("candidates", { eq: { trade_date: d, status: "new", stage: "triage" }, limit: 5000 })).sort((a, b) => Number(b.priority) - Number(a.priority));
    const done = (await ctx.store.select("llm_calls", { eq: { cost_date: d, purpose: "triage" } })).length;
    const cap = Math.max(0, cfg.max_llm_items_per_day - done);
    if (todo.length > cap) {
      for (const c of todo.slice(cap)) await ctx.store.update("candidates", { id: c.id }, { status: "rejected", reject_reason: `not scored: daily LLM item cap ${cfg.max_llm_items_per_day} reached (lower priority)` });
      todo = todo.slice(0, cap);
    }
  } else {
    // final thesis only for triage results that could pass: bullish, material, reaction expected, near the threshold
    const scored = await ctx.store.select("candidates", { eq: { trade_date: d, status: "scored", stage: "triage" }, limit: 5000 });
    todo = scored.filter((c) => c.direction === "bullish" && Number(c.materiality) >= cfg.min_materiality && c.expected_reaction && Number(c.score) >= 0.45);
    // cost cap: at most max_thesis_per_day thesis calls per trading day, highest triage score first
    todo.sort((a, b) => Number(b.score) - Number(a.score));
    const thesisDone = (await ctx.store.select("llm_calls", { eq: { cost_date: d, purpose: "thesis" } })).length;
    const thesisCap = Math.max(0, cfg.max_thesis_per_day - thesisDone);
    if (todo.length > thesisCap) {
      for (const c of todo.slice(thesisCap)) await ctx.store.update("candidates", { id: c.id }, { status: "rejected", reject_reason: `not scored: daily thesis cap ${cfg.max_thesis_per_day} reached (lower triage score)` });
      todo = todo.slice(0, thesisCap);
    }
  }
  if (!llm) {
    r.note = "LLM unavailable (no API key): nothing scored";
    for (const c of todo) await ctx.store.update("candidates", { id: c.id }, { status: "error", reject_reason: "LLM unavailable: not scored, not traded" });
    return r;
  }
  const items = new Map((await ctx.store.select("news_items", { in: { col: "id", values: [...new Set(todo.map((c) => c.news_item_id))] } })).map((i) => [i.id, i]));
  const model = kind === "triage" ? cfg.triage_model : cfg.thesis_model;
  const CONC = kind === "triage" ? 16 : 8; // Haiku first pass is short; 16 at once halves the wall time
  let i = 0;
  while (i < todo.length) {
    if (timeLeft(ctx, t0) < 15_000) break;
    const stopAt = kind === "triage" ? TRIAGE_STOP_MIN : THESIS_STOP_MIN;
    if (etMinutes(ctx.now()) >= stopAt && etMinutes(ctx.now()) < 16 * 60) {
      r.stopped = true;
      r.note = `stopped ${kind} at ${Math.floor(stopAt / 60)}:${String(stopAt % 60).padStart(2, "0")} ET to keep the order window`;
      for (const c of todo.slice(i)) await ctx.store.update("candidates", { id: c.id }, { status: "rejected", reject_reason: "not scored before the order window closed" });
      break;
    }
    const batch = todo.slice(i, i + CONC);
    i += batch.length;
    await Promise.all(
      batch.map(async (c) => {
        const it = items.get(c.news_item_id);
        if (!it) return;
        const res = await analyze(llm, model, kind, { ticker: c.ticker, url: it.url, source: it.source_id, published_at: it.published_at, headline: it.headline, text: [it.summary, it.body].filter(Boolean).join("\n") });
        if (!res.ok) {
          r.errors++;
          const killed = res.error === "llm_killed";
          await ctx.store.update("candidates", { id: c.id }, { status: "error", reject_reason: killed ? "LLM halted by spend kill switch: not scored, not traded" : `model output rejected (${res.error}): not traded`, model, prompt_version: ANALYST_PROMPT_VERSION, updated_at: ctx.now().toISOString() });
          if (killed) r.stopped = true;
          return;
        }
        const a: Analysis = res.data;
        const trust = Number(sources.find((s) => s.id === c.source_id)?.trust ?? 0);
        const prior = Number(events.find((e) => e.event_type === a.event_type)?.trust ?? 0.3);
        const score = computeScore({ materiality: a.materiality, confidence: a.confidence, source_trust: trust, event_prior: prior });
        const base = { analysis: a, direction: a.direction, event_type: a.event_type, materiality: a.materiality, confidence: a.confidence, expected_reaction: a.expected_reaction === "yes", source_trust: trust, event_prior: prior, score, model, prompt_version: ANALYST_PROMPT_VERSION, stage: kind, updated_at: ctx.now().toISOString() };
        let status = "scored";
        let reason: string | null = null;
        if (a.unsure) {
          status = "unsure";
          reason = `model unsure, not acted on: ${a.unsure_reason || "no reason given"}`;
          r.unsure++;
        } else if (a.ticker.toUpperCase() !== c.ticker) {
          status = "rejected";
          reason = `model analysed ${a.ticker} not ${c.ticker}: not traded`;
        } else if (!a.specific_event) {
          status = "rejected";
          reason = "not one specific news event";
        } else if (a.risk_flags.some((f) => /inject/i.test(f))) {
          status = "rejected";
          reason = "model flagged prompt injection: untrusted text never acted on";
        }
        await ctx.store.update("candidates", { id: c.id }, { ...base, status, reject_reason: reason });
        r.scored++;
      }),
    );
  }
  r.remaining = Math.max(0, todo.length - i);
  return r;
}

// ---------------------------------------------------------------- exits
async function syncEntries(ctx: JobContext) {
  const pending = await ctx.store.select("trades", { eq: { status: "entry_submitted", dry_run: false } });
  for (const t of pending) {
    const [o] = await ctx.store.select("orders", { eq: { trade_id: t.id, purpose: "entry" } });
    if (!o) continue;
    const b = await refreshOrder(ctx, o);
    if (b?.status === "filled") await ctx.store.update("trades", { id: t.id }, { status: "open", qty: b.filled_qty, entry_price: b.filled_avg_price, entry_filled_at: b.filled_at, needs_oco: true, updated_at: ctx.now().toISOString() });
  }
}

export async function enforceJob(ctx: JobContext): Promise<JobResult> {
  const d = tradeDate(ctx);
  const cal = await loadCalendar(ctx);
  const { cfg } = await loadConfig(ctx);
  const slot = ctx.now().toISOString().slice(0, 15);
  return runOnce(ctx, "enforce", `enforce:${slot}`, async () => ({ done: true, summary: { exits: await planExits(ctx, cal.isTradingDay(d) ? d : cal.next(d) ?? d, cfg, cal) } }));
}

export async function planExits(ctx: JobContext, d: string, cfg: PilotConfig, cal: TradingCalendar) {
  const dry = isDryRun(ctx.env, d);
  const out = { exits: [] as string[], trims: [] as string[], skipped: [] as string[], warnings: [] as string[] };
  if (!ctx.broker) {
    out.warnings.push(`broker unavailable: ${ctx.brokerError}`);
    return out;
  }
  await syncEntries(ctx);
  const account = await ctx.broker.account();
  const positions = await ctx.broker.positions();
  const open = await ctx.store.select("trades", { eq: { status: "open" } });
  const rec = reconcile({ account, positions, trades: open.map((t) => ({ id: t.id, ticker: t.ticker, entry_date: t.entry_date, qty: Number(t.qty), sector: t.gate_result?.sector ?? null, source_id: t.source_id })), cfg, cal, today: d });
  out.warnings.push(...rec.warnings, ...rec.breaches);
  const adverse = await ctx.store.select("candidates", { eq: { trade_date: d, direction: "bearish", is_held: true } });
  const etm = etMinutes(ctx.now());
  // Market DAY orders only: sent before 9:30 ET they queue and fill at the open. Auction orders (opg/cls) are not used:
  // the Alpaca paper account lapsed all three opg buys on 15 Dec 2026 without a fill. After the close: defer.
  const tif: "day" | null = etm < 16 * 60 ? "day" : null;
  if (!tif) {
    out.skipped.push("market is closed for the day: exits deferred to the next decide run");
    return out;
  }

  for (const t of open) {
    const pos = positions.find((p) => p.symbol === t.ticker);
    if (!pos || pos.qty <= 0) {
      out.skipped.push(`${t.ticker}: no broker position (closed by stop/take-profit; settle records it)`);
      continue;
    }
    let reason: string | null = null;
    let detail = "";
    let act = rec.actions.find((a) => a.trade_id === t.id && a.kind === "exit");
    // A trade planned to be sold before today's close is final-flatten's job: never sell it in the morning or mid-session.
    if (act?.reason === "hold_limit" && t.planned_exit_mode === "close" && t.planned_exit_date === d) act = undefined;
    if (t.planned_exit_mode === "open" && t.planned_exit_date <= d) {
      reason = "time";
      detail = `planned exit at the open of ${t.planned_exit_date}`;
    } else if (act) {
      reason = act.reason === "hold_limit" ? "time" : act.reason;
      detail = act.detail;
    } else {
      const bad = adverse.find((c) => c.ticker === t.ticker && Number(c.materiality) >= cfg.min_materiality && c.status === "scored");
      if (bad) {
        reason = "adverse_news";
        detail = `bearish news (materiality ${Number(bad.materiality).toFixed(2)}) candidate ${bad.id}`;
      }
    }
    if (!reason) {
      const trim = rec.actions.find((a) => a.trade_id === t.id && a.kind === "trim");
      if (trim) {
        const c = await cancelProtective(ctx, "decide", t);
        if (!c.ok) {
          out.skipped.push(`${t.ticker}: trim skipped, protective order not confirmed cancelled${c.filledLeg ? " (it filled)" : ""}`);
          continue;
        }
        const n = (await ctx.store.select("orders", { eq: { trade_id: t.id, purpose: "trim" } })).length + 1;
        const r = await submitTracked(ctx, "decide", t, { symbol: t.ticker, qty: trim.qty, side: "sell", type: "market", time_in_force: tif, client_order_id: clientOrderId(t.id, "trim", n) }, "trim", dry);
        await ctx.store.update("trades", { id: t.id }, { needs_oco: true, updated_at: ctx.now().toISOString() });
        out.trims.push(`${t.ticker}: sell ${trim.qty} (${trim.detail}) -> ${r.status}`);
      }
      continue;
    }
    const c = await cancelProtective(ctx, "decide", t);
    if (!c.ok) {
      out.skipped.push(`${t.ticker}: exit not sent, protective order not confirmed cancelled${c.filledLeg ? " (protective order filled; settle records the exit)" : ""}`);
      continue;
    }
    const prior = await ctx.store.select("orders", { eq: { trade_id: t.id, purpose: "exit" } });
    if (prior.some((o) => !["canceled", "expired", "rejected", "error"].includes(o.status))) {
      out.skipped.push(`${t.ticker}: exit already submitted`);
      continue;
    }
    const r = await submitTracked(ctx, "decide", t, { symbol: t.ticker, qty: Math.floor(pos.qty), side: "sell", type: "market", time_in_force: tif, client_order_id: clientOrderId(t.id, "exit", prior.length + 1) }, "exit", dry);
    if (r.status !== "error") await ctx.store.update("trades", { id: t.id }, { status: "exit_submitted", exit_reason: reason, updated_at: ctx.now().toISOString() });
    out.exits.push(`${t.ticker}: sell ${Math.floor(pos.qty)} (${reason}: ${detail}) -> ${r.status}`);
  }
  for (const a of rec.actions.filter((x) => x.reason === "unknown_position")) out.warnings.push(`${a.ticker}: position with no reason-ledger row; not traded automatically, reported to Karthik`);
  await ctx.store.setState("reconciler_breaches", { date: d, breaches: rec.breaches, warnings: rec.warnings, at: ctx.now().toISOString() });
  await logEvent(ctx, { job: "decide", step: "exits", output: JSON.stringify(out).slice(0, 3500), level: rec.breaches.length ? "halt" : "info" });
  return out;
}

// ---------------------------------------------------------------- entries
export async function placeEntries(ctx: JobContext, d: string, cfg: PilotConfig, version: number, cal: TradingCalendar) {
  const dry = isDryRun(ctx.env, d);
  const out: Record<string, any> = { dry_run: dry, placed: [] as string[], rejected: 0, considered: 0 };
  const etm = etMinutes(ctx.now());
  const candidates = (await ctx.store.select("candidates", { eq: { trade_date: d, status: "scored" }, limit: 5000 })).filter((c) => !c.is_held || c.direction === "bullish");
  if (!ctx.broker) {
    out.halted = `broker unavailable: ${ctx.brokerError}`;
    return out;
  }
  // Buys are sent ONLY between 07:00 and 09:27 ET on the trade date, whichever job asks. Before 07:00 there is no
  // pre-market price and the morning's news is missing (a late scheduler trigger placed buys at 01:34 ET on 16 Dec);
  // after 16:00 a day order would fill the NEXT session while the trade records today as its entry date.
  if (etm < ENTRY_OPEN_MIN) {
    out.halted = "too early for buys (before 07:00 ET): nothing sent, candidates kept for the morning run";
    return out;
  }
  if (etm >= OPG_CUTOFF_MIN) {
    out.halted = "order window for the open has passed (9:27 ET): no entries today, no chasing intraday";
    for (const c of candidates) await ctx.store.update("candidates", { id: c.id }, { status: "rejected", reject_reason: out.halted });
    return out;
  }
  // Half days (13:00 ET close, e.g. 24 Dec): the same-day sell runs from 14:00 ET, so a buy would be stuck over the
  // holiday with its stop cancelled. No new buys; exits still run.
  if ((ctx.env.NO_ENTRY_DATES ?? []).includes(d)) {
    out.halted = "early-close day (market shuts at 13:00 ET): no new buys today, so nothing is held over the holiday";
    for (const c of candidates) await ctx.store.update("candidates", { id: c.id }, { status: "rejected", reject_reason: out.halted });
    return out;
  }
  const account = await ctx.broker.account();
  const positions = await ctx.broker.positions();
  const stored = (await ctx.store.getState<{ date: string; breaches: string[] }>("reconciler_breaches")) ?? { date: "", breaches: [] };
  const todaysBreaches = stored.date === d ? stored.breaches : [];
  // Daily-loss switch: with a 1-day hold the book is flat before the open, so the broker's day change is ~0.
  // Also compare the last two closing snapshots, and use whichever day change is worse.
  const closes = (await ctx.store.select("equity_snapshots", { order: { col: "taken_at", asc: false }, limit: 40 })).filter((x) => x.trade_date < d && (x.label === "settle" || x.label === "baseline"));
  const lastClose = closes[0];
  const prevClose = lastClose ? closes.find((x) => x.trade_date < lastClose.trade_date) : undefined;
  const brokerPct = account.last_equity > 0 ? (account.equity - account.last_equity) / account.last_equity : 0;
  const closePct = lastClose && prevClose && Number(prevClose.equity) > 0 ? (Number(lastClose.equity) - Number(prevClose.equity)) / Number(prevClose.equity) : 0;
  const [eqNow, eqPrev] = closePct < brokerPct && lastClose && prevClose ? [Number(lastClose.equity), Number(prevClose.equity)] : [account.equity, account.last_equity];
  const kill = evaluateKillSwitches({ equity: eqNow, lastEquity: eqPrev, llmSpendToday: await llmSpend(ctx, d), cfg, reconcilerBreaches: todaysBreaches, paperUrlOk: true });
  out.kill = kill;

  const allTrades = await ctx.store.select("trades", { eq: { dry_run: dry } });
  const window = cal.between(ctx.env.PILOT_START, ctx.env.PILOT_END);
  const pace = paceController({
    required: cfg.required_completed_trades,
    completed: allTrades.filter((t) => t.status === "closed").length,
    open: allTrades.filter((t) => ["entry_submitted", "open", "exit_submitted"].includes(t.status)).length,
    tradingDaysTotal: window.length,
    tradingDaysElapsed: window.filter((x) => x < d).length,
    baseMinScore: cfg.min_score,
  });
  out.pace = pace;
  await logEvent(ctx, { job: "decide", step: "pace", output: pace.note });

  const live = allTrades.filter((t) => ["entry_submitted", "open"].includes(t.status));
  const todays = allTrades.filter((t) => t.entry_date === d && t.status !== "rejected");
  const state: PortfolioState = {
    equity: account.equity,
    cash: account.cash,
    pending_buy_notional: todays.filter((t) => t.status === "entry_submitted").reduce((s, t) => s + Number(t.gate_result?.size?.est_notional ?? 0), 0),
    open_positions: live.length,
    entries_today: todays.length,
    held_tickers: [...new Set([...positions.map((p) => p.symbol), ...allTrades.filter((t) => ["entry_submitted", "open", "exit_submitted"].includes(t.status)).map((t) => t.ticker)])],
    halted_reasons: kill.entriesHalted ? kill.reasons : [],
  };
  const items = new Map((await ctx.store.select("news_items", { in: { col: "id", values: [...new Set(candidates.map((c) => c.news_item_id))] } })).map((i) => [i.id, i]));
  const statsRows = await ctx.store.select("ticker_stats", { eq: { trade_date: d } });
  const sources = await ctx.store.select("sources");
  const exit = plannedExit(d, cfg.max_hold_days, cal, ctx.env.PILOT_END);

  for (const c of candidates.sort((a, b) => Number(b.score) - Number(a.score))) {
    out.considered++;
    const it = items.get(c.news_item_id);
    const ts = statsRows.find((s) => s.ticker === c.ticker);
    let sector: string | null = ts?.sector ?? null;
    if (!sector && ctx.finnhub && c.direction === "bullish" && Number(c.score) >= pace.effectiveMinScore) {
      sector = await ctx.finnhub.profileSector(c.ticker).catch(() => null);
      if (sector) await ctx.store.update("ticker_stats", { ticker: c.ticker, trade_date: d }, { sector });
    }
    const a = c.analysis ?? {};
    const input: GateInput = {
      ticker: c.ticker,
      direction: c.direction,
      materiality: Number(c.materiality),
      confidence: Number(c.confidence),
      expected_reaction: !!c.expected_reaction,
      event_type: c.event_type,
      source_id: c.source_id,
      source_trust: Number(c.source_trust),
      event_prior: Number(c.event_prior),
      item_url: it?.url ?? null,
      analysis_url: a.source_url ?? null,
      published_at: it?.published_at ?? null,
      previous_cutoff: (await ctx.store.getState<string>("last_decide_cutoff")) ?? new Date(ctx.now().getTime() - cfg.max_news_age_hours * 3_600_000).toISOString(),
      now: ctx.now().toISOString(),
      injection_flag: !!c.injection,
      ticker_evidence: !!c.ticker_evidence,
      price: ts?.price != null ? Number(ts.price) : null,
      adv20_usd: ts?.adv20_usd != null ? Number(ts.adv20_usd) : null,
      tradable: !!ts?.tradable,
      is_common_stock: !!ts?.is_common_stock,
      preopen_move_pct: c.preopen_move_pct != null ? Number(c.preopen_move_pct) : null,
      sector,
    };
    const g = riskGate(input, state, cfg, pace.effectiveMinScore);
    const gateRecord = { ...g, sector, inputs: { ...input } };
    if (!g.pass || !g.size || !it) {
      out.rejected++;
      await ctx.store.update("candidates", { id: c.id }, { status: "rejected", stage: "gate", gate: gateRecord, min_score_used: pace.effectiveMinScore, reject_reason: g.reject_reason ?? "no news item", config_version: version, updated_at: ctx.now().toISOString() });
      continue;
    }
    const pre = preOrderCheck({ qty: g.size.qty, price: input.price! }, state, cfg);
    if (!pre.ok) {
      out.rejected++;
      await ctx.store.update("candidates", { id: c.id }, { status: "rejected", stage: "gate", gate: gateRecord, reject_reason: `pre-order check: ${pre.reason}` });
      continue;
    }
    const srcName = sources.find((s) => s.id === c.source_id)?.name ?? c.source_id;
    const thesis: string[] = a.thesis ?? [];
    const reason = [
      `Bought ${c.ticker} because of one news event: "${it.headline}" (${srcName}, published ${it.published_at} UTC, ${it.url}).`,
      `Event type: ${c.event_type}. Thesis: ${thesis.join(" ")}`,
      `Score ${g.score.toFixed(3)} = 0.35 x materiality ${input.materiality.toFixed(2)} + 0.25 x confidence ${input.confidence.toFixed(2)} + 0.25 x source trust ${input.source_trust.toFixed(2)} + 0.15 x event prior ${input.event_prior.toFixed(2)}; threshold ${pace.effectiveMinScore.toFixed(2)}.`,
      `Size ${g.size.pct}% of equity, ${g.size.qty} shares at about $${input.price!.toFixed(2)}; cash after about $${g.size.est_cash_after.toFixed(2)}.`,
      `Exit plan: ${exit.mode === "close" ? `sell with a market order in the afternoon of ${exit.date}, before the close` : `sell with a market order queued for the open of ${exit.date}`}, or earlier on a ${cfg.stop_pct}% stop, a ${cfg.take_profit_pct}% take-profit, or adverse news.`,
      `Risks flagged: ${(a.risk_flags ?? []).join(", ") || "none"}.`,
    ].join("\n");
    const [trade] = await ctx.store.insertIgnore(
      "trades",
      {
        candidate_id: c.id,
        news_item_id: it.id,
        ticker: c.ticker,
        status: "planned",
        reason,
        thesis: thesis.join("\n"),
        headline: it.headline,
        source_id: c.source_id,
        source_url: it.url,
        news_published_at: it.published_at,
        event_type: c.event_type,
        score: g.score,
        trust_used: input.source_trust,
        gate_result: gateRecord,
        config_version: version,
        entry_date: d,
        planned_exit_date: exit.date,
        planned_exit_mode: exit.mode,
        target_qty: g.size.qty,
        dry_run: dry,
      },
      "candidate_id",
    );
    if (!trade) continue; // duplicate trigger: trade already exists for this candidate
    const r = await submitTracked(ctx, "decide", trade, { symbol: c.ticker, qty: g.size.qty, side: "buy", type: "market", time_in_force: "day", client_order_id: clientOrderId(trade.id, "entry") }, "entry", dry);
    const ok = r.status !== "error" && r.status !== "rejected";
    await ctx.store.update("trades", { id: trade.id }, { status: ok ? "entry_submitted" : "rejected", updated_at: ctx.now().toISOString() });
    await ctx.store.update("candidates", { id: c.id }, { status: ok ? "accepted" : "rejected", stage: "gate", gate: gateRecord, min_score_used: pace.effectiveMinScore, reject_reason: ok ? null : `broker refused the order: ${r.row?.status_reason ?? r.status}` });
    if (ok) {
      state.pending_buy_notional += g.size.est_notional;
      state.open_positions++;
      state.entries_today++;
      state.held_tickers.push(c.ticker);
      out.placed.push(`${c.ticker} x${g.size.qty} (score ${g.score.toFixed(3)}) -> ${r.status}`);
    } else out.rejected++;
  }
  await logEvent(ctx, { job: "decide", step: "entries", output: JSON.stringify({ placed: out.placed, rejected: out.rejected, halted: state.halted_reasons }).slice(0, 3000), reasoning: pace.note });
  return out;
}
