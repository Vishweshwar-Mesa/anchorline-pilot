import { PilotConfig, sizingBand } from "../config";
import { Account, Position } from "../broker/types";
import { TradingCalendar } from "../time";
import { holdBreach } from "./hold";
import { sectorBlocked } from "./gate";

export interface OpenTradeView {
  id: string;
  ticker: string;
  entry_date: string;
  qty: number;
  sector?: string | null;
  source_id?: string;
}

export interface ReconcileAction {
  trade_id: string | null;
  ticker: string;
  kind: "trim" | "exit";
  reason: "over_cap" | "hold_limit" | "condition_change" | "flatten_all" | "unknown_position";
  qty: number;
  detail: string;
}

export interface ReconcileResult {
  breaches: string[]; // hard-rule breaches -> halt new entries + report
  warnings: string[];
  actions: ReconcileAction[];
  positionPcts: Record<string, number>;
}

/**
 * Independent reconciler. Reads Alpaca positions (source of truth) and re-checks the hard rules
 * without trusting anything the decide step computed.
 */
export function reconcile(x: { account: Account; positions: Position[]; trades: OpenTradeView[]; cfg: PilotConfig; cal: TradingCalendar; today: string }): ReconcileResult {
  const { account, positions, trades, cfg, cal, today } = x;
  const breaches: string[] = [];
  const warnings: string[] = [];
  const actions: ReconcileAction[] = [];
  const positionPcts: Record<string, number> = {};
  const band = sizingBand(cfg);

  if (account.cash < 0) breaches.push(`cash is negative (${account.cash.toFixed(2)})`);
  else if (account.equity > 0 && (account.cash / account.equity) * 100 < cfg.cash_reserve_pct) warnings.push(`cash ${((account.cash / account.equity) * 100).toFixed(1)}% is below the ${cfg.cash_reserve_pct}% reserve`);

  for (const p of positions) {
    if (p.qty < 0) breaches.push(`${p.symbol}: short position found (${p.qty})`);
    const pct = account.equity > 0 ? (p.market_value / account.equity) * 100 : 0;
    positionPcts[p.symbol] = Math.round(pct * 100) / 100;
    const t = trades.find((tr) => tr.ticker === p.symbol);
    if (!t) {
      warnings.push(`${p.symbol}: position not linked to any trade row`);
      actions.push({ trade_id: null, ticker: p.symbol, kind: "exit", reason: "unknown_position", qty: p.qty, detail: "position without a reason ledger row is closed" });
      continue;
    }
    if (cfg.flatten_all) {
      actions.push({ trade_id: t.id, ticker: p.symbol, kind: "exit", reason: "flatten_all", qty: p.qty, detail: "flatten_all condition" });
      continue;
    }
    const blocked = cfg.ticker_blocklist.includes(p.symbol) || (cfg.ticker_allowlist.length > 0 && !cfg.ticker_allowlist.includes(p.symbol)) || sectorBlocked(t.sector ?? null, cfg.sector_blocklist) || (t.source_id ? cfg.source_blocklist.includes(t.source_id) : false);
    if (blocked) {
      actions.push({ trade_id: t.id, ticker: p.symbol, kind: "exit", reason: "condition_change", qty: p.qty, detail: "position no longer allowed under current conditions" });
      continue;
    }
    const h = holdBreach(t.entry_date, today, cfg.max_hold_days, cal);
    // One day over (the exit is being sent in this run) is a warning; it would otherwise halt every new entry that day.
    // More than one day over means an exit already failed once: that is a breach.
    if (h.overLimit) (h.dayNumber > cfg.max_hold_days + 1 ? breaches : warnings).push(`${p.symbol}: held ${h.dayNumber} trading days, limit ${cfg.max_hold_days}${h.dayNumber > cfg.max_hold_days + 1 ? "" : " (exit sent now)"}`);
    if (h.mustExitNow) {
      actions.push({ trade_id: t.id, ticker: p.symbol, kind: "exit", reason: "hold_limit", qty: p.qty, detail: `trading day ${h.dayNumber} of max ${cfg.max_hold_days}` });
      continue;
    }
    if (pct > cfg.max_position_pct) {
      const targetValue = (account.equity * band.trimToPct) / 100;
      const keep = Math.floor(targetValue / p.current_price);
      const sell = Math.max(0, p.qty - keep);
      // drift above the cap is trimmed (normal); a position far above the brief's 10% rule means sizing failed -> breach
      if (pct > Math.max(cfg.max_position_pct, 10) + 2) breaches.push(`${p.symbol}: ${pct.toFixed(2)}% of equity, cap ${cfg.max_position_pct}%`);
      else warnings.push(`${p.symbol}: drifted to ${pct.toFixed(2)}% (cap ${cfg.max_position_pct}%)`);
      if (sell > 0) actions.push({ trade_id: t.id, ticker: p.symbol, kind: "trim", reason: "over_cap", qty: sell, detail: `${pct.toFixed(2)}% > ${cfg.max_position_pct}%: trim to ${band.trimToPct}%` });
    }
  }
  return { breaches, warnings, actions, positionPcts };
}
