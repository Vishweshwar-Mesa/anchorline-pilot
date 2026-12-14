/** Time helpers. US trade dates are in America/New_York; reports are shown in IST. */

export function etDate(d: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
}

export function etMinutes(d: Date = new Date()): number {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hour: "2-digit", minute: "2-digit", hour12: false }).formatToParts(d);
  const h = Number(parts.find((p) => p.type === "hour")!.value) % 24;
  const m = Number(parts.find((p) => p.type === "minute")!.value);
  return h * 60 + m;
}

export function fmtIST(iso: string | Date | null | undefined, withDate = true): string {
  if (!iso) return "-";
  const d = typeof iso === "string" ? new Date(iso) : iso;
  if (isNaN(d.getTime())) return "-";
  const opts: Intl.DateTimeFormatOptions = withDate
    ? { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", hour12: false }
    : { timeZone: "Asia/Kolkata", hour: "2-digit", minute: "2-digit", hour12: false };
  return new Intl.DateTimeFormat("en-GB", opts).format(d) + " IST";
}

export function weekdayLabel(date: string): string {
  const d = new Date(date + "T12:00:00Z");
  return new Intl.DateTimeFormat("en-GB", { weekday: "short", day: "2-digit", month: "short", year: "numeric", timeZone: "UTC" }).format(d);
}

export function hoursBetween(a: Date | string, b: Date | string): number {
  return (new Date(b).getTime() - new Date(a).getTime()) / 3_600_000;
}

/** Trading-day arithmetic over an explicit calendar (list of YYYY-MM-DD trading dates, ascending). */
export class TradingCalendar {
  constructor(public days: string[]) {
    this.days = [...days].sort();
  }
  isTradingDay(d: string) {
    return this.days.includes(d);
  }
  /** Entry day counts as day 1. tradingDayNumber(entry, entry) = 1. */
  tradingDayNumber(entry: string, d: string): number {
    return this.days.filter((x) => x >= entry && x <= d).length;
  }
  addTradingDays(d: string, n: number): string | undefined {
    const i = this.days.indexOf(d);
    if (i < 0) return undefined;
    return this.days[i + n];
  }
  previous(d: string): string | undefined {
    return [...this.days].reverse().find((x) => x < d);
  }
  next(d: string): string | undefined {
    return this.days.find((x) => x > d);
  }
  between(a: string, b: string) {
    return this.days.filter((x) => x >= a && x <= b);
  }
}
