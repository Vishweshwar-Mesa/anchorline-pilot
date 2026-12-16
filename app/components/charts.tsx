"use client";
/**
 * Chart kit (plain SVG, no chart library). Rules from the data-viz method:
 * one y-axis per chart, thin marks (2px lines, 4px rounded bar ends), 2px gaps between stacked fills,
 * fixed categorical slot order (validated: --s1 blue, --s2 orange, --s3 aqua), legend + direct labels,
 * hover/focus tooltip on every chart, and a table view next to each chart (rendered by the page).
 * Text always uses text tokens, never a series colour.
 */
import { useId, useMemo, useState, type ReactNode } from "react";

const fmtPct = (v: number | null | undefined, dp = 2) => (v == null || !Number.isFinite(v) ? "-" : `${v >= 0 ? "+" : ""}${v.toFixed(dp)}%`);
const fmtUsd = (v: number | null | undefined, dp = 2) => (v == null || !Number.isFinite(v) ? "-" : `$${v.toLocaleString("en-US", { minimumFractionDigits: dp, maximumFractionDigits: dp })}`);

function niceTicks(min: number, max: number, count = 4): number[] {
  if (!Number.isFinite(min) || !Number.isFinite(max)) return [0];
  if (min === max) { min -= 1; max += 1; }
  const span = max - min;
  const step0 = span / count;
  const mag = Math.pow(10, Math.floor(Math.log10(step0)));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => span / s <= count + 0.5) ?? 10 * mag;
  const out: number[] = [];
  for (let v = Math.floor(min / step) * step; v <= max + step * 0.001; v += step) out.push(Number(v.toFixed(10)));
  return out;
}

/** Tooltip placed at a fraction of the plot width; flips to the left of the cursor past 60%. */
function Tip({ at, children }: { at: number; children: ReactNode }) {
  const pct = Math.min(100, Math.max(0, at * 100));
  const flip = pct > 60;
  return (
    <div className="viz-tip" style={flip ? { right: `calc(${100 - pct}% + 12px)`, top: 4 } : { left: `calc(${pct}% + 12px)`, top: 4 }} role="status">
      {children}
    </div>
  );
}

// ------------------------------------------------------------------ time series (lines)
export interface LineSeries { name: string; slot: 1 | 2 | 3; dashed?: boolean; points: { x: string; y: number | null; note?: string }[] }

export function LineChart({ title, series, height = 240, unit = "pct", zeroLine = true }: { title: string; series: LineSeries[]; height?: number; unit?: "pct" | "usd"; zeroLine?: boolean }) {
  const W = 640, H = height, L = 52, R = 96, T = 12, B = 28;
  const id = useId();
  const [hover, setHover] = useState<number | null>(null);
  const xs = useMemo(() => [...new Set(series.flatMap((s) => s.points.map((p) => p.x)))].sort(), [series]);
  const vals = series.flatMap((s) => s.points.map((p) => p.y)).filter((v): v is number => v != null && Number.isFinite(v));
  let lo = Math.min(...vals, zeroLine ? 0 : Infinity), hi = Math.max(...vals, zeroLine ? 0 : -Infinity);
  // a flat or nearly flat line: give the axis some room so tick labels never repeat
  const pad = Math.max(unit === "usd" ? 1 : 0.05, Math.abs(hi) * 0.005);
  if (Number.isFinite(lo) && Number.isFinite(hi) && hi - lo < pad) { lo -= pad; hi += pad; }
  const ticks = niceTicks(lo, hi);
  const y0 = ticks[0], y1 = ticks[ticks.length - 1];
  const sx = (i: number) => L + (xs.length <= 1 ? (W - L - R) / 2 : (i / (xs.length - 1)) * (W - L - R));
  const sy = (v: number) => T + (1 - (v - y0) / (y1 - y0 || 1)) * (H - T - B);
  const f = unit === "usd" ? (v: number) => fmtUsd(v, 0) : (v: number) => fmtPct(v, 1);
  const shortX = (x: string) => {
    const d = new Date(x);
    return Number.isNaN(d.getTime()) ? x : d.toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", ...(xs.length < 8 ? { hour: "2-digit", minute: "2-digit", hour12: false } : {}) });
  };
  const labelEvery = Math.max(1, Math.ceil(xs.length / 6));
  // direct end labels, nudged apart so they never collide
  const ends = series.map((s) => { const last = [...s.points].sort((a, b) => a.x.localeCompare(b.x)).reverse().find((p) => p.y != null); return last ? { s, y: sy(last.y as number), v: last.y as number } : null; }).filter(Boolean) as { s: LineSeries; y: number; v: number }[];
  ends.sort((a, b) => a.y - b.y);
  for (let i = 1; i < ends.length; i++) if (ends[i].y - ends[i - 1].y < 16) ends[i].y = ends[i - 1].y + 16;
  return (
    <figure className="viz" aria-labelledby={`${id}-t`}>
      <figcaption id={`${id}-t`} className="sr-only">{title}</figcaption>
      <div className="viz-legend" aria-hidden="true">
        {series.map((s) => <span key={s.name}><i className={`sw s${s.slot}${s.dashed ? " dashed" : ""}`} />{s.name}</span>)}
      </div>
      <div className="viz-plot" onMouseLeave={() => setHover(null)}>
        <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={title} onMouseMove={(e) => {
          const r = (e.currentTarget as SVGSVGElement).getBoundingClientRect();
          const px = ((e.clientX - r.left) / r.width) * W;
          let best = 0, bd = Infinity;
          xs.forEach((_, i) => { const d = Math.abs(sx(i) - px); if (d < bd) { bd = d; best = i; } });
          setHover(best);
        }}>
          {ticks.map((t) => (
            <g key={t}>
              <line x1={L} x2={W - R} y1={sy(t)} y2={sy(t)} className={t === 0 && zeroLine ? "viz-zero" : "viz-grid"} />
              <text x={L - 8} y={sy(t)} dy="0.32em" textAnchor="end" className="viz-tick">{f(t)}</text>
            </g>
          ))}
          {xs.map((x, i) => (i % labelEvery === 0 || i === xs.length - 1 ? <text key={x} x={sx(i)} y={H - 8} textAnchor="middle" className="viz-tick">{shortX(x)}</text> : null))}
          {series.map((s) => {
            // draw in time order whatever order the caller passed, so a line never runs backwards
            const pts = (s.points.map((p) => ({ i: xs.indexOf(p.x), y: p.y })).filter((p) => p.y != null && p.i >= 0) as { i: number; y: number }[]).sort((a, b) => a.i - b.i);
            const d = pts.map((p, k) => `${k ? "L" : "M"}${sx(p.i).toFixed(1)},${sy(p.y).toFixed(1)}`).join("");
            return (
              <g key={s.name}>
                <path d={d} className={`viz-line s${s.slot}${s.dashed ? " dashed" : ""}`} />
                {pts.length <= 12 ? pts.map((p) => <circle key={p.i} cx={sx(p.i)} cy={sy(p.y)} r={4} className={`viz-dot s${s.slot}`} />) : null}
              </g>
            );
          })}
          {ends.map((e) => <text key={e.s.name} x={W - R + 8} y={e.y} dy="0.32em" className="viz-endlabel">{e.s.name} {f(e.v)}</text>)}
          {hover != null ? <line x1={sx(hover)} x2={sx(hover)} y1={T} y2={H - B} className="viz-cross" /> : null}
          {hover != null ? series.map((s) => { const p = s.points.find((q) => q.x === xs[hover]); return p?.y != null ? <circle key={s.name} cx={sx(hover)} cy={sy(p.y)} r={5} className={`viz-dot s${s.slot} ring`} /> : null; }) : null}
        </svg>
        {hover != null ? (
          <Tip at={sx(hover) / W}>
            <div className="viz-tip-h">{shortX(xs[hover])}</div>
            {series.map((s) => { const p = s.points.find((q) => q.x === xs[hover]); return <div key={s.name}><i className={`sw s${s.slot}${s.dashed ? " dashed" : ""}`} />{s.name}: <b>{p?.y == null ? "-" : f(p.y)}</b>{p?.note ? <span className="muted"> {p.note}</span> : null}</div>; })}
          </Tip>
        ) : null}
      </div>
    </figure>
  );
}

// ------------------------------------------------------------------ stacked bars (cost per day by model)
export function StackedBars({ title, rows, keys, refLines = [], unit = "usd" }: { title: string; rows: ({ date: string } & Record<string, number | string>)[]; keys: { key: string; slot: 1 | 2 | 3 }[]; refLines?: { value: number; label: string }[]; unit?: "usd" }) {
  const W = 640, H = 220, L = 52, R = 16, T = 14, B = 28, GAP = 2;
  const id = useId();
  const [hover, setHover] = useState<number | null>(null);
  const totals = rows.map((r) => keys.reduce((a, k) => a + Number(r[k.key] ?? 0), 0));
  const ticks = niceTicks(0, Math.max(...totals, ...refLines.map((r) => r.value), 0.01));
  const top = ticks[ticks.length - 1];
  const sy = (v: number) => T + (1 - v / top) * (H - T - B);
  const band = (W - L - R) / Math.max(rows.length, 1);
  const bw = Math.min(48, band * 0.6);
  const fmt = (v: number) => (v < 1 ? `$${v.toFixed(3)}` : fmtUsd(v));
  return (
    <figure className="viz" aria-labelledby={`${id}-t`}>
      <figcaption id={`${id}-t`} className="sr-only">{title}</figcaption>
      <div className="viz-legend" aria-hidden="true">{keys.map((k) => <span key={k.key}><i className={`sw box s${k.slot}`} />{k.key}</span>)}</div>
      <div className="viz-plot" onMouseLeave={() => setHover(null)}>
        <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={title}>
          {ticks.map((t) => (
            <g key={t}><line x1={L} x2={W - R} y1={sy(t)} y2={sy(t)} className={t === 0 ? "viz-zero" : "viz-grid"} /><text x={L - 8} y={sy(t)} dy="0.32em" textAnchor="end" className="viz-tick">{fmt(t)}</text></g>
          ))}
          {rows.map((r, i) => {
            const cx = L + band * i + band / 2;
            let acc = 0;
            return (
              <g key={r.date} onMouseEnter={() => setHover(i)} onFocus={() => setHover(i)} tabIndex={0} aria-label={`${r.date}: ${fmt(totals[i])}`}>
                <rect x={L + band * i} y={T} width={band} height={H - T - B} className="viz-hit" />
                {keys.map((k, ki) => {
                  const v = Number(r[k.key] ?? 0);
                  if (v <= 0) return null;
                  const y = sy(acc + v), h = sy(acc) - sy(acc + v);
                  acc += v;
                  const isTop = keys.slice(ki + 1).every((k2) => Number(r[k2.key] ?? 0) <= 0);
                  return <rect key={k.key} x={cx - bw / 2} y={y + (acc - v > 0 ? 0 : 0)} width={bw} height={Math.max(1, h - (acc - v > 0 ? GAP : 0))} rx={isTop ? 4 : 0} className={`viz-bar s${k.slot}`} />;
                })}
                <text x={cx} y={sy(totals[i]) - 6} textAnchor="middle" className="viz-value">{fmt(totals[i])}</text>
                <text x={cx} y={H - 8} textAnchor="middle" className="viz-tick">{r.date.slice(5)}</text>
              </g>
            );
          })}
          {refLines.map((l) => (
            <g key={l.label}><line x1={L} x2={W - R} y1={sy(l.value)} y2={sy(l.value)} className="viz-ref" /><text x={W - R} y={sy(l.value) - 4} textAnchor="end" className="viz-reflabel">{l.label}</text></g>
          ))}
        </svg>
        {hover != null ? (
          <Tip at={(L + band * hover + band / 2) / W}>
            <div className="viz-tip-h">US date {rows[hover].date}</div>
            {keys.map((k) => <div key={k.key}><i className={`sw box s${k.slot}`} />{k.key}: <b>{fmt(Number(rows[hover][k.key] ?? 0))}</b></div>)}
            <div>Total: <b>{fmt(totals[hover])}</b></div>
          </Tip>
        ) : null}
      </div>
    </figure>
  );
}

// ------------------------------------------------------------------ horizontal bars (counts, one hue)
/** Server pages pass a format NAME, never a function: functions cannot cross from a server page into this client component. */
const HB_FORMATS = {
  num: (v: number) => v.toLocaleString("en-US"),
  usd: (v: number) => v.toLocaleString("en-US", { style: "currency", currency: "USD" }),
  pct: (v: number) => `${v.toFixed(2)}%`,
} as const;

export function HBars({ title, rows, format = "num", max }: { title: string; rows: { label: string; value: number | null; note?: string }[]; format?: keyof typeof HB_FORMATS; max?: number }) {
  const valueLabel = HB_FORMATS[format];
  const [hover, setHover] = useState<number | null>(null);
  const top = max ?? Math.max(1, ...rows.map((r) => r.value ?? 0));
  return (
    <figure className="viz" aria-label={title}>
      <ul className="hbars" role="list">
        {rows.map((r, i) => (
          <li key={r.label} onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)} tabIndex={0} onFocus={() => setHover(i)} onBlur={() => setHover(null)} aria-label={`${r.label}: ${r.value == null ? "not recorded" : valueLabel(r.value)}`}>
            <span className="hb-label">{r.label}</span>
            <span className="hb-track"><span className={`hb-fill${hover === i ? " on" : ""}`} style={{ width: r.value == null ? 0 : `${Math.max(0.5, (r.value / top) * 100)}%` }} /></span>
            <span className="hb-value">{r.value == null ? "-" : valueLabel(r.value)}</span>
            {hover === i && r.note ? <span className="hb-note">{r.note}</span> : null}
          </li>
        ))}
      </ul>
    </figure>
  );
}

// ------------------------------------------------------------------ dumbbell: trust at start vs now
export function Dumbbell({ title, rows, floor }: { title: string; rows: { label: string; from: number; to: number; note?: string }[]; floor?: number }) {
  const W = 640, rowH = 34, L = 170, R = 60, T = 22;
  const H = T + rows.length * rowH + 8;
  const sx = (v: number) => L + v * (W - L - R);
  const [hover, setHover] = useState<number | null>(null);
  return (
    <figure className="viz" aria-label={title}>
      <div className="viz-legend" aria-hidden="true"><span><i className="sw dot hollow" />starting trust</span><span><i className="sw dot s1" />trust now</span>{floor != null ? <span><i className="sw ref" />ignored below {floor.toFixed(2)}</span> : null}</div>
      <div className="viz-plot">
        <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={title}>
          {[0, 0.25, 0.5, 0.75, 1].map((t) => <g key={t}><line x1={sx(t)} x2={sx(t)} y1={T - 6} y2={H - 4} className="viz-grid" /><text x={sx(t)} y={T - 10} textAnchor="middle" className="viz-tick">{t.toFixed(2)}</text></g>)}
          {floor != null ? <line x1={sx(floor)} x2={sx(floor)} y1={T - 6} y2={H - 4} className="viz-ref" /> : null}
          {rows.map((r, i) => {
            const y = T + i * rowH + rowH / 2;
            return (
              <g key={r.label} onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)} tabIndex={0} onFocus={() => setHover(i)} onBlur={() => setHover(null)} aria-label={`${r.label}: ${r.from.toFixed(2)} to ${r.to.toFixed(3)}`}>
                <rect x={0} y={y - rowH / 2} width={W} height={rowH} className="viz-hit" />
                <text x={L - 12} y={y} dy="0.32em" textAnchor="end" className="viz-cat">{r.label}</text>
                <line x1={sx(r.from)} x2={sx(r.to)} y1={y} y2={y} className="viz-conn" />
                <circle cx={sx(r.from)} cy={y} r={5} className="viz-dot hollow" />
                <circle cx={sx(r.to)} cy={y} r={6} className="viz-dot s1 ring" />
                <text x={W - R + 8} y={y} dy="0.32em" className="viz-value">{r.to.toFixed(3)}</text>
                {hover === i && r.note ? <text x={sx(Math.max(r.from, r.to)) + 12} y={y - 11} className="viz-tick">{r.note}</text> : null}
              </g>
            );
          })}
        </svg>
      </div>
    </figure>
  );
}

// ------------------------------------------------------------------ bullet meter: spend vs alert / kill
export function Bullet({ value, alert, kill, label }: { value: number; alert: number; kill: number; label: string }) {
  const max = kill * 1.15;
  const p = (v: number) => `${Math.min(100, (v / max) * 100)}%`;
  const level = value >= kill ? "critical" : value >= alert ? "warning" : "good";
  const text = level === "critical" ? "Kill limit reached: model calls stopped, exits still run" : level === "warning" ? "Above the alert line" : "Below the alert line";
  return (
    <div className="bullet" role="meter" aria-valuemin={0} aria-valuemax={kill} aria-valuenow={Number(value.toFixed(4))} aria-label={label}>
      <div className="bullet-track"><div className={`bullet-fill st-${level}`} style={{ width: p(value) }} /><div className="bullet-mark" style={{ left: p(alert) }} /><div className="bullet-mark kill" style={{ left: p(kill) }} /></div>
      <div className="bullet-scale"><span style={{ left: p(alert) }}>alert {fmtUsd(alert)}</span><span style={{ left: p(kill) }}>kill {fmtUsd(kill)}</span></div>
      <div className={`status-line st-${level}`}><b aria-hidden="true">{level === "good" ? "✓" : level === "warning" ? "!" : "■"}</b> {text}</div>
    </div>
  );
}
