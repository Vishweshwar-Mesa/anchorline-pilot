/** Formatters. Money in USD with 2 decimals and separators; returns as signed % with an arrow (never colour alone). */

export function fmtUsd(v: number | null | undefined, opts: { signed?: boolean } = {}): string {
  if (v == null || !Number.isFinite(v)) return "-";
  const s = Math.abs(v).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  if (opts.signed) return `${v > 0 ? "+" : v < 0 ? "-" : ""}$${s}`;
  return `${v < 0 ? "-" : ""}$${s}`;
}

export function fmtPct(v: number | null | undefined, digits = 2): string {
  if (v == null || !Number.isFinite(v)) return "-";
  return `${v > 0 ? "+" : v < 0 ? "-" : ""}${Math.abs(v).toFixed(digits)}%`;
}

export function fmtNum(v: number | null | undefined, digits = 0): string {
  if (v == null || !Number.isFinite(Number(v))) return "-";
  return Number(v).toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

export function fmtIst(iso: string | null | undefined, withDate = true): string {
  if (!iso) return "-";
  const d = new Date(iso);
  if (isNaN(d.getTime())) return "-";
  const o: Intl.DateTimeFormatOptions = withDate
    ? { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", hour12: false }
    : { timeZone: "Asia/Kolkata", hour: "2-digit", minute: "2-digit", hour12: false };
  return `${new Intl.DateTimeFormat("en-GB", o).format(d)} IST`;
}

/** Signed value with arrow and colour. Colour is never the only signal. */
export function Delta({ value, kind = "pct", unknownReason }: { value: number | null | undefined; kind?: "pct" | "usd"; unknownReason?: string }) {
  if (value == null || !Number.isFinite(value)) return <span className="flat num" title={unknownReason ?? "not known yet"}>-</span>;
  const cls = value > 0 ? "gain" : value < 0 ? "loss" : "flat";
  const arrow = value > 0 ? "▲" : value < 0 ? "▼" : "◆";
  const label = value > 0 ? "up" : value < 0 ? "down" : "unchanged";
  return (
    <span className={`${cls} num nowrap`}>
      <span aria-hidden="true">{arrow} </span>
      <span className="sr-only">{label} </span>
      {kind === "pct" ? fmtPct(value) : fmtUsd(value, { signed: true })}
    </span>
  );
}
