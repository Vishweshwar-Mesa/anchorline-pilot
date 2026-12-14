import { fmtIst, fmtPct } from "./format";

export interface Series {
  name: string;
  dashed?: boolean;
  points: { x: string; y: number | null; label?: string }[];
}

/**
 * Hand-rolled SVG line chart (no client JS). Portfolio solid, benchmark dashed. Axes labelled with units,
 * native <title> tooltips on points, and a table alternative is rendered by the caller.
 * Fewer than 2 points -> "No data yet".
 */
export function LineChart({ series, yUnit = "%", title, height = 220, yFormat }: { series: Series[]; yUnit?: string; title: string; height?: number; yFormat?: (v: number) => string }) {
  const W = 640;
  const H = height;
  const pad = { l: 56, r: 12, t: 10, b: 34 };
  const xs = [...new Set(series.flatMap((s) => s.points.map((p) => p.x)))].sort();
  const ys = series.flatMap((s) => s.points.map((p) => p.y)).filter((v): v is number => v != null && Number.isFinite(v));
  const main = series[0]?.points.filter((p) => p.y != null) ?? [];
  if (xs.length < 2 || main.length < 2 || !ys.length) return <div className="state">No data yet. A chart needs at least two recorded points.</div>;
  let lo = Math.min(...ys, 0);
  let hi = Math.max(...ys, 0);
  if (hi - lo < 0.5) {
    hi += 0.25;
    lo -= 0.25;
  }
  const fmt = yFormat ?? ((v: number) => (yUnit === "%" ? fmtPct(v, 1) : v.toFixed(2)));
  const X = (x: string) => pad.l + (xs.indexOf(x) / (xs.length - 1)) * (W - pad.l - pad.r);
  const Y = (y: number) => pad.t + (1 - (y - lo) / (hi - lo)) * (H - pad.t - pad.b);
  const ticks = Array.from({ length: 5 }, (_, i) => lo + ((hi - lo) * i) / 4);
  const xTicks = xs.length <= 6 ? xs : [xs[0], xs[Math.floor(xs.length / 3)], xs[Math.floor((2 * xs.length) / 3)], xs[xs.length - 1]];
  return (
    <figure className="chart" style={{ margin: 0 }}>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`${title}. Table below lists every point.`}>
        <title>{title}</title>
        {ticks.map((t, i) => (
          <g key={i}>
            <line className="grid-line" x1={pad.l} x2={W - pad.r} y1={Y(t)} y2={Y(t)} />
            <text className="tick" x={pad.l - 6} y={Y(t) + 4} textAnchor="end">{fmt(t)}</text>
          </g>
        ))}
        <line className="axis" x1={pad.l} x2={W - pad.r} y1={Y(0)} y2={Y(0)} />
        <line className="axis" x1={pad.l} x2={pad.l} y1={pad.t} y2={H - pad.b} />
        {xTicks.map((x) => (
          <text key={x} className="tick" x={X(x)} y={H - pad.b + 16} textAnchor="middle">{shortX(x)}</text>
        ))}
        <text className="tick" x={pad.l} y={H - 4}>time (IST)</text>
        <text className="tick" x={4} y={pad.t + 8}>{yUnit === "%" ? "return %" : yUnit}</text>
        {series.map((s) => {
          const pts = s.points.filter((p) => p.y != null).sort((a, b) => a.x.localeCompare(b.x));
          if (pts.length < 2) return null;
          const d = pts.map((p, i) => `${i ? "L" : "M"}${X(p.x).toFixed(1)},${Y(p.y!).toFixed(1)}`).join(" ");
          return (
            <g key={s.name}>
              <path d={d} className={s.dashed ? "line-spy" : "line-portfolio"} />
              {!s.dashed &&
                pts.map((p) => (
                  <circle key={p.x} cx={X(p.x)} cy={Y(p.y!)} r={3} className="dot">
                    <title>{`${s.name} ${p.label ?? fmtIst(p.x)}: ${fmt(p.y!)}`}</title>
                  </circle>
                ))}
            </g>
          );
        })}
      </svg>
      <figcaption className="legend">
        {series.map((s) => (
          <span key={s.name}>
            <span className={`sw${s.dashed ? " dashed" : ""}`} aria-hidden="true" />
            {s.name}
            {s.dashed ? " (dashed)" : " (solid)"}
          </span>
        ))}
      </figcaption>
    </figure>
  );
}

function shortX(x: string) {
  if (/^\d{4}-\d{2}-\d{2}$/.test(x)) return x.slice(5);
  const d = new Date(x);
  if (isNaN(d.getTime())) return x;
  return new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short" }).format(d);
}
