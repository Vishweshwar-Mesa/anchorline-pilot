import { PilotConfig, STARTING_EQUITY } from "../config";

export interface KillState {
  entriesHalted: boolean;
  llmHalted: boolean;
  reasons: string[];
  llmReasons: string[];
  dailyChangePct: number;
  drawdownPct: number;
  llmSpendToday: number;
  llmAlert: boolean;
}

/** Kill switches in code. Exits never depend on them; only NEW entries and LLM calls are halted. */
export function evaluateKillSwitches(x: {
  equity: number;
  lastEquity: number;
  llmSpendToday: number;
  cfg: PilotConfig;
  reconcilerBreaches: string[];
  paperUrlOk: boolean;
}): KillState {
  const reasons: string[] = [];
  const llmReasons: string[] = [];
  const dailyChangePct = x.lastEquity > 0 ? ((x.equity - x.lastEquity) / x.lastEquity) * 100 : 0;
  const drawdownPct = ((x.equity - STARTING_EQUITY) / STARTING_EQUITY) * 100;
  if (!x.paperUrlOk) reasons.push("paper URL check failed: everything halted");
  if (dailyChangePct <= -x.cfg.daily_loss_halt_pct) reasons.push(`equity down ${dailyChangePct.toFixed(2)}% on the day (halt at -${x.cfg.daily_loss_halt_pct}%)`);
  if (drawdownPct <= -x.cfg.drawdown_halt_pct) reasons.push(`equity down ${drawdownPct.toFixed(2)}% from $100,000 (halt at -${x.cfg.drawdown_halt_pct}%)`);
  if (x.cfg.halt_new_entries) reasons.push("new entries halted by Karthik's condition");
  if (x.cfg.end_pilot_early) reasons.push("pilot ended early by Karthik's condition");
  for (const b of x.reconcilerBreaches) reasons.push(`reconciler breach: ${b}`);
  if (x.llmSpendToday >= x.cfg.daily_llm_kill_usd) llmReasons.push(`LLM spend today $${x.llmSpendToday.toFixed(2)} reached kill threshold $${x.cfg.daily_llm_kill_usd}`);
  if (!x.paperUrlOk) llmReasons.push("paper URL check failed");
  return {
    entriesHalted: reasons.length > 0 || llmReasons.length > 0,
    llmHalted: llmReasons.length > 0,
    reasons: [...reasons, ...llmReasons.map((r) => `LLM halted: ${r}`)],
    llmReasons,
    dailyChangePct,
    drawdownPct,
    llmSpendToday: x.llmSpendToday,
    llmAlert: x.llmSpendToday >= x.cfg.daily_llm_alert_usd,
  };
}
