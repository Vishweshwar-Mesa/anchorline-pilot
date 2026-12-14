import { TradingCalendar } from "../time";

/**
 * Holding rule (ASSUMED interpretation, see docs/PROJECT_CONTEXT.md):
 * entry day = trading day 1; sell at the OPEN of trading day `maxHold` (default 3), never later than the pilot end.
 * maxHold = 1 -> sell at the CLOSE of the entry day. Anything that would land after the pilot end -> CLOSE of pilot end.
 */
export function plannedExit(entryDate: string, maxHold: number, cal: TradingCalendar, pilotEnd: string): { date: string; mode: "open" | "close" } {
  if (maxHold <= 1) return { date: entryDate, mode: "close" };
  const d = cal.addTradingDays(entryDate, maxHold - 1);
  if (!d || d > pilotEnd) return { date: pilotEnd >= entryDate ? pilotEnd : entryDate, mode: "close" };
  return { date: d, mode: "open" };
}

/**
 * Independent hold check used by the reconciler (does not trust planned_exit_date).
 * Returns true if a position entered on `entryDate` must be sold at or before the next open on `today`.
 */
export function holdBreach(entryDate: string, today: string, maxHold: number, cal: TradingCalendar): { mustExitNow: boolean; overLimit: boolean; dayNumber: number } {
  const dayNumber = cal.tradingDayNumber(entryDate, today);
  return { dayNumber, mustExitNow: dayNumber >= maxHold, overLimit: dayNumber > maxHold };
}
