import { BrokerOrder, DEAD_STATUSES, OrderRequest } from "../broker/types";
import { Row } from "../store/types";
import { JobContext, logEvent } from "./context";

/** client_order_id always contains the full trade id, so every Alpaca order maps back to its reason-ledger row. */
export function clientOrderId(tradeId: string, purpose: "entry" | "oco" | "exit" | "trim", n = 1): string {
  return `anc-${tradeId}-${purpose}${n}`;
}
export function tradeIdFromClientOrderId(cid: string): string | null {
  return cid.match(/^anc-([0-9a-f-]{36})-/)?.[1] ?? null;
}

const ACTIVE = new Set(["new", "accepted", "pending_new", "accepted_for_bidding", "held", "partially_filled", "pending_replace", "submitted"]);

/**
 * Idempotent submit: inserts the order row first (unique client_order_id), then calls the broker.
 * A duplicate trigger finds the row and does NOT submit again. If an earlier attempt crashed mid-way,
 * the broker is asked by client_order_id before anything is resubmitted.
 */
export async function submitTracked(ctx: JobContext, job: string, trade: Row, req: OrderRequest, purpose: "entry" | "oco" | "exit" | "trim", dryRun: boolean): Promise<{ status: string; order?: BrokerOrder; row: Row; duplicate: boolean }> {
  const existing = (await ctx.store.select("orders", { eq: { client_order_id: req.client_order_id } }))[0];
  if (existing && existing.status !== "submitting" && existing.status !== "error") return { status: existing.status, row: existing, duplicate: true };
  const base = {
    trade_id: trade.id,
    client_order_id: req.client_order_id,
    purpose,
    side: req.side,
    qty: req.qty,
    order_type: req.type,
    time_in_force: req.time_in_force,
    order_class: req.order_class ?? null,
    limit_price: req.take_profit?.limit_price ?? req.limit_price ?? null,
    stop_price: req.stop_loss?.stop_price ?? null,
    updated_at: ctx.now().toISOString(),
  };
  let row = existing;
  if (!row) {
    const ins = await ctx.store.insertIgnore("orders", { ...base, status: dryRun ? "dry_run" : "submitting", submitted_at: ctx.now().toISOString() }, "client_order_id");
    if (!ins.length) return { status: "duplicate", row: (await ctx.store.select("orders", { eq: { client_order_id: req.client_order_id } }))[0], duplicate: true };
    row = ins[0];
  }
  if (dryRun) {
    await logEvent(ctx, { job, step: "order_dry_run", input_summary: `${req.side} ${req.qty} ${req.symbol} ${req.type}/${req.time_in_force}`, output: "DRY_RUN: not sent to broker" });
    return { status: "dry_run", row, duplicate: false };
  }
  if (!ctx.broker) throw new Error(`broker unavailable: ${ctx.brokerError}`);
  // crashed earlier between insert and submit? ask the broker first
  const already = await ctx.broker.orderByClientId(req.client_order_id).catch(() => null);
  try {
    const o = already ?? (await ctx.broker.submitOrder(req));
    const [upd] = await ctx.store.update("orders", { client_order_id: req.client_order_id }, { alpaca_order_id: o.id, status: o.status, raw: o, updated_at: ctx.now().toISOString() });
    await logEvent(ctx, { job, step: `order_${purpose}`, input_summary: `${req.side} ${req.qty} ${req.symbol} ${req.type}/${req.time_in_force} cid=${req.client_order_id}`, output: `broker status ${o.status} id ${o.id}` });
    return { status: o.status, order: o, row: upd, duplicate: !!already };
  } catch (e: any) {
    const msg = String(e?.message ?? e).slice(0, 300);
    const [upd] = await ctx.store.update("orders", { client_order_id: req.client_order_id }, { status: "error", status_reason: msg, updated_at: ctx.now().toISOString() });
    await logEvent(ctx, { job, step: `order_${purpose}_failed`, level: "error", input_summary: `${req.side} ${req.qty} ${req.symbol}`, output: msg });
    return { status: "error", row: upd, duplicate: false };
  }
}

/** Pull the latest state of an order from the broker into orders/fills. Returns the broker order (or null). */
export async function refreshOrder(ctx: JobContext, orderRow: Row): Promise<BrokerOrder | null> {
  if (!ctx.broker || orderRow.status === "dry_run") return null;
  const o = await ctx.broker.orderByClientId(orderRow.client_order_id);
  if (!o) return null;
  await ctx.store.update("orders", { id: orderRow.id }, { alpaca_order_id: o.id, status: o.status, filled_qty: o.filled_qty, filled_avg_price: o.filled_avg_price, raw: o, updated_at: ctx.now().toISOString() });
  if (o.status === "filled" && o.filled_avg_price != null) {
    await ctx.store.insertIgnore("fills", { order_id: orderRow.id, trade_id: orderRow.trade_id, side: o.side, qty: o.filled_qty, price: o.filled_avg_price, filled_at: o.filled_at ?? ctx.now().toISOString() }, "order_id");
  }
  return o;
}

/**
 * Cancel every active protective (OCO) order of a trade and CONFIRM it is cancelled before an exit is sent
 * (avoids "held for orders" conflicts). Returns false if any could not be confirmed.
 */
export async function cancelProtective(ctx: JobContext, job: string, trade: Row): Promise<{ ok: boolean; filledLeg?: BrokerOrder }> {
  if (!ctx.broker) return { ok: false };
  const rows = (await ctx.store.select("orders", { eq: { trade_id: trade.id, purpose: "oco" } })).filter((r) => r.status !== "dry_run");
  for (const r of rows) {
    const o = await ctx.broker.orderByClientId(r.client_order_id);
    if (!o) continue;
    const legs = [o, ...(o.legs ?? [])];
    const filled = legs.find((l) => l.status === "filled");
    if (filled) {
      await refreshOrder(ctx, r);
      return { ok: false, filledLeg: filled };
    }
    if (DEAD_STATUSES.has(o.status) && legs.every((l) => DEAD_STATUSES.has(l.status) || l.status === "replaced")) continue;
    try {
      await ctx.broker.cancelOrder(o.id);
    } catch (e) {
      // 422 usually means the order already filled or was cancelled between the read and the cancel: re-read below decides.
      await logEvent(ctx, { job, step: "oco_cancel", input_summary: `${trade.ticker} ${r.client_order_id}`, output: `cancel call failed: ${String((e as Error).message ?? e).slice(0, 160)}; re-reading`, level: "warn" });
    }
    let confirmed = false;
    for (let i = 0; i < 6; i++) {
      const c = await ctx.broker.orderByClientId(r.client_order_id);
      const all = c ? [c, ...(c.legs ?? [])] : [];
      if (all.some((l) => l.status === "filled")) {
        await refreshOrder(ctx, r);
        return { ok: false, filledLeg: all.find((l) => l.status === "filled") };
      }
      if (c && all.every((l) => !ACTIVE.has(l.status) && l.status !== "pending_cancel")) {
        confirmed = true;
        break;
      }
      await new Promise((res) => setTimeout(res, ctx.broker!.name === "mock" ? 0 : 700));
    }
    await ctx.store.update("orders", { id: r.id }, { status: confirmed ? "canceled" : "pending_cancel", updated_at: ctx.now().toISOString() });
    await logEvent(ctx, { job, step: "oco_cancel", input_summary: `${trade.ticker} ${r.client_order_id}`, output: confirmed ? "cancel confirmed" : "cancel NOT confirmed", level: confirmed ? "info" : "warn" });
    if (!confirmed) return { ok: false };
  }
  return { ok: true };
}

export function isActive(status: string) {
  return ACTIVE.has(status);
}
