"use client";
/**
 * Interactive ROI model. Every input is editable and shows its default; every output shows its formula.
 * Inputs marked "assumption" are not measured: change them to Anchorline's own numbers.
 */
import { useState } from "react";

type Inputs = { hours: number; rate: number; fx: number; days: number; families: number; modelDay: number; infraMonth: number };

const usd = (v: number, dp = 2) => (Number.isFinite(v) ? `$${v.toLocaleString("en-US", { minimumFractionDigits: dp, maximumFractionDigits: dp })}` : "-");
const inr = (v: number) => (Number.isFinite(v) ? `₹${Math.round(v).toLocaleString("en-IN")}` : "-");
const num = (v: number, dp = 0) => (Number.isFinite(v) ? v.toLocaleString("en-US", { minimumFractionDigits: dp, maximumFractionDigits: dp }) : "-");

function Field({ label, hint, value, def, onChange, step = 1, min = 0, max }: { label: string; hint?: string; value: number; def: number; onChange: (v: number) => void; step?: number; min?: number; max?: number }) {
  return (
    <label>
      <span>{label} <span className="xsmall muted">(default {def})</span></span>
      <input type="number" inputMode="decimal" value={Number.isFinite(value) ? value : ""} step={step} min={min} max={max} onChange={(e) => onChange(e.target.value === "" ? NaN : Number(e.target.value))} />
      {hint ? <span className="hint">{hint}</span> : null}
    </label>
  );
}

export default function RoiModule({ measuredModelDay, capacity }: { measuredModelDay: number; capacity: number }) {
  const defaults: Inputs = { hours: 2, rate: 1000, fx: 85, days: 252, families: 14, modelDay: Math.round(measuredModelDay * 1000) / 1000, infraMonth: 0 };
  const [v, setV] = useState<Inputs>(defaults);
  const set = (k: keyof Inputs) => (x: number) => setV((p) => ({ ...p, [k]: x }));
  const ok = (x: number) => (Number.isFinite(x) && x >= 0 ? x : 0);
  const i = { hours: ok(v.hours), rate: ok(v.rate), fx: ok(v.fx) || 1, days: ok(v.days), families: Math.max(1, ok(v.families)), modelDay: ok(v.modelDay), infraMonth: ok(v.infraMonth) };

  const hoursYear = i.hours * i.days;
  const valueYearInr = hoursYear * i.rate;
  const valueYearUsd = valueYearInr / i.fx;
  const runDayUsd = i.modelDay + (i.infraMonth * 12) / Math.max(1, i.days);
  const runYearUsd = i.modelDay * i.days + i.infraMonth * 12;
  const runYearInr = runYearUsd * i.fx;
  const perFamilyMonth = (fam: number) => (runYearUsd / 12) / Math.max(1, fam);
  const net = valueYearInr - runYearInr;
  const multiple = runYearInr > 0 ? valueYearInr / runYearInr : Infinity;

  return (
    <div className="roi">
      <form className="roi-inputs" aria-label="ROI inputs" onSubmit={(e) => e.preventDefault()}>
        <Field label="Analyst hours per trading day" def={defaults.hours} value={v.hours} step={0.25} onChange={set("hours")} hint="From the case: about two hours before every US open." />
        <Field label="Analyst cost per hour (₹)" def={defaults.rate} value={v.rate} step={100} onChange={set("rate")} hint="Assumption: change to Anchorline's real cost." />
        <Field label="US dollar to rupee" def={defaults.fx} value={v.fx} step={0.5} onChange={set("fx")} hint="Assumption." />
        <Field label="Trading days per year" def={defaults.days} value={v.days} onChange={set("days")} hint="US market, about 252." />
        <label>
          <span>Families served: <b className="num">{num(i.families)}</b> <span className="xsmall muted">(default 14, up to {capacity})</span></span>
          <input type="range" min={1} max={capacity} value={i.families} onChange={(e) => set("families")(Number(e.target.value))} aria-valuetext={`${i.families} families`} />
        </label>
        <Field label="Model cost per day ($)" def={defaults.modelDay} value={v.modelDay} step={0.01} onChange={set("modelDay")} hint="Default is the measured average from the pilot's AI calls." />
        <Field label="Hosting and data per month ($)" def={defaults.infraMonth} value={v.infraMonth} step={1} onChange={set("infraMonth")} hint="Free tiers today. At scale, assume Vercel Pro $20 and Neon about $19 a month (assumptions)." />
        <button type="button" className="theme-toggle" onClick={() => setV(defaults)}>Reset to defaults</button>
      </form>
      <div className="stack">
        <div className="stat-row" style={{ marginTop: 0 }}>
          <div className="stat"><div className="k">Hours saved a day</div><div className="v">{num(i.hours, 2)}</div><div className="math">= input</div></div>
          <div className="stat"><div className="k">A week</div><div className="v">{num(i.hours * 5, 1)}</div><div className="math">= {num(i.hours, 2)} x 5</div></div>
          <div className="stat"><div className="k">A year</div><div className="v">{num(hoursYear)}</div><div className="math">= {num(i.hours, 2)} x {num(i.days)}</div></div>
          <div className="stat"><div className="k">Value of time a year</div><div className="v">{inr(valueYearInr)}</div><div className="math">= {num(hoursYear)} h x ₹{num(i.rate)} (≈ {usd(valueYearUsd, 0)})</div></div>
        </div>
        <div className="stat-row" style={{ marginTop: 0 }}>
          <div className="stat"><div className="k">Running cost a day</div><div className="v">{usd(runDayUsd, 3)}</div><div className="math">= {usd(i.modelDay, 3)} model + {usd(i.infraMonth)} x 12 / {num(i.days)}</div></div>
          <div className="stat"><div className="k">Running cost a year</div><div className="v">{usd(runYearUsd)}</div><div className="math">= {usd(i.modelDay, 3)} x {num(i.days)} + {usd(i.infraMonth)} x 12 (≈ {inr(runYearInr)})</div></div>
          <div className="stat"><div className="k">Per family a month</div><div className="v">{usd(perFamilyMonth(i.families), 3)}</div><div className="math">= {usd(runYearUsd)} / 12 / {num(i.families)}</div></div>
          <div className="stat"><div className="k">At 14 vs {capacity} families</div><div className="v" style={{ fontSize: "var(--fs-16)" }}>{usd(perFamilyMonth(14), 3)} vs {usd(perFamilyMonth(capacity), 3)}</div><div className="math">same pipeline, cost split more ways</div></div>
        </div>
        <div className="stat-row" style={{ marginTop: 0 }}>
          <div className="stat"><div className="k">Net saving a year</div><div className="v">{inr(net)}</div><div className="math">= {inr(valueYearInr)} - {inr(runYearInr)}</div></div>
          <div className="stat"><div className="k">ROI multiple</div><div className="v">{Number.isFinite(multiple) ? `${num(multiple, 0)}x` : "no running cost"}</div><div className="math">= value of time / running cost</div></div>
        </div>
        <p className="xsmall muted">The saving counts analyst time only. It does not count trading gains or losses: those are shown separately as the pilot&apos;s real numbers. Scaling: there is one shared portfolio pipeline, so model cost does not grow with the number of families; only the per-family view and reporting grow.</p>
      </div>
    </div>
  );
}
