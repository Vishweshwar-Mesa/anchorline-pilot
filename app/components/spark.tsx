/** Server-rendered sparkline for KPI tiles: one series, no axes, last point marked. Decorative: the tile states the value. */
export function Sparkline({ values, slot = 1 }: { values: (number | null)[]; slot?: 1 | 2 | 3 }) {
  const v = values.filter((x): x is number => x != null && Number.isFinite(x));
  if (v.length < 2) return null;
  const W = 120, H = 32, P = 3;
  const lo = Math.min(...v), hi = Math.max(...v);
  const sx = (i: number) => P + (i / (v.length - 1)) * (W - 2 * P);
  const sy = (y: number) => P + (1 - (y - lo) / (hi - lo || 1)) * (H - 2 * P);
  const d = v.map((y, i) => `${i ? "L" : "M"}${sx(i).toFixed(1)},${sy(y).toFixed(1)}`).join("");
  return (
    <svg className="spark" viewBox={`0 0 ${W} ${H}`} aria-hidden="true" focusable="false">
      <path d={d} className={`viz-line s${slot}`} />
      <circle cx={sx(v.length - 1)} cy={sy(v[v.length - 1])} r={3} className={`viz-dot s${slot}`} />
    </svg>
  );
}

/** Two-part bar for "cash vs invested" (part of a whole, two segments, labelled). */
export function SplitBar({ parts }: { parts: { label: string; value: number; slot: 1 | 2 | 3 }[] }) {
  const total = parts.reduce((a, p) => a + Math.max(0, p.value), 0);
  if (total <= 0) return <div className="state">Nothing recorded yet.</div>;
  return (
    <div>
      <div className="split" role="img" aria-label={parts.map((p) => `${p.label} ${((p.value / total) * 100).toFixed(1)}%`).join(", ")}>
        {parts.filter((p) => p.value > 0).map((p) => <span key={p.label} className={`split-seg s${p.slot}`} style={{ width: `${(p.value / total) * 100}%` }} />)}
      </div>
      <div className="viz-legend">
        {parts.map((p) => <span key={p.label}><i className={`sw box s${p.slot}`} />{p.label} <b className="num">{((p.value / total) * 100).toFixed(1)}%</b></span>)}
      </div>
    </div>
  );
}
