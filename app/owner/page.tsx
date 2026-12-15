import Link from "next/link";
import { loadOwner } from "@/lib/dashboard/data";
import { Delta, fmtIst, fmtUsd } from "../components/format";
import { LineChart } from "../components/charts";
import { SplitBar } from "../components/spark";
import { Card, Expand, Kpi, PageHead, Progress, TableWrap, loadFailed, staleText } from "../components/ui";

export const revalidate = 30; // public pages: at most one database read per 30 s per page, so crawlers or refresh loops cannot starve the jobs
export const metadata = { title: "Mr Anand - Anchorline Capital Pilot" };

const TITLE = "Mr Anand: how the pilot is doing";

export default async function OwnerPage() {
  const r = await loadOwner();
  if (!r.ok) return <main id="main"><PageHead title={TITLE} />{loadFailed(r)}</main>;
  const d = r.data;
  const s = d.summary;
  const invested = d.positions.reduce((a, p) => a + (Number.isFinite(p.value) ? p.value : 0), 0);
  const cash = s.cash ?? Math.max(0, (s.equity ?? 100_000) - invested);
  const cashPct = s.cashPct ?? 100;
  const ruleRows = [
    { ok: d.largestPct <= d.cfg.max_position_pct, title: `No stock above ${d.cfg.max_position_pct}% of the portfolio`, now: d.positions.length ? `largest now ${d.largestPct.toFixed(1)}%` : "nothing held now" },
    { ok: cashPct >= d.cfg.cash_reserve_pct, title: `At least ${d.cfg.cash_reserve_pct}% kept in cash`, now: `cash now ${cashPct.toFixed(1)}%` },
    { ok: d.overdue === 0, title: `Every stock sold within ${d.cfg.max_hold_days} trading day${d.cfg.max_hold_days === 1 ? "" : "s"}`, now: d.overdue ? `${d.overdue} past its sell date` : "none overdue" },
    { ok: d.halts.length === 0, title: `Safety stops: ${d.cfg.daily_loss_halt_pct}% daily loss, ${d.cfg.drawdown_halt_pct}% drawdown, AI spend $${d.cfg.daily_llm_kill_usd}/day`, now: d.halts.length ? `active: ${d.halts.join("; ")}` : "none triggered" },
  ];
  const costVsPnl = d.pnl != null && d.pnl !== 0 ? `${((d.costTotal / Math.abs(d.pnl)) * 100).toFixed(2)}% of the ${d.pnl >= 0 ? "gain" : "loss"}` : "no gain or loss yet";
  return (
    <main id="main">
      <PageHead eyebrow="Owner view" title={TITLE} sub={<>The whole pilot on one page, in plain words. Figures as of {fmtIst(s.asOf)}. Times in IST.</>} />
      <div className="grid" style={{ marginBottom: 16 }}>
        <Kpi span="col-3" big label="Total value" value={<span className="num">{fmtUsd(s.equity ?? 100_000)}</span>} note={s.equity == null ? "starting value; first update after the US open" : "started at $100,000.00"} />
        <Kpi span="col-3" big label="Gain or loss" value={<Delta value={d.pnl} kind="usd" unknownReason="no snapshot yet" />} note={<Delta value={s.returnPct} unknownReason="no snapshot yet" />} />
        <Kpi span="col-3" big label="Versus the market (SPY)" value={<Delta value={s.vsSpyPct} unknownReason="not known yet" />} note={`SPY ${s.spyReturnPct == null ? "not known yet" : `${s.spyReturnPct >= 0 ? "+" : ""}${s.spyReturnPct.toFixed(2)}%`} over the same time`} />
        <div className="col-3"><Progress completed={s.completed} required={s.required} daysLeft={s.daysLeft} open={s.openCount} pilotEnd={s.pilotEnd} compact /></div>
      </div>
      <div className="grid">
        <Card title="In plain words" span="col-5">
          <p>{d.paragraph}</p>
          <h3 style={{ marginTop: 12 }}>Where the money is</h3>
          <SplitBar parts={[{ label: "In stocks", value: invested, slot: 1 }, { label: "Cash", value: cash, slot: 3 }]} />
        </Card>
        <Card title="Cost of running it versus the result" span="col-7">
          <div className="stat-row" style={{ marginTop: 0 }}>
            <div className="stat"><div className="k">AI cost so far</div><div className="v">{fmtUsd(d.costTotal)}</div><div className="xsmall muted">{d.costDays} day{d.costDays === 1 ? "" : "s"} of runs</div></div>
            <div className="stat"><div className="k">AI cost today</div><div className="v">{fmtUsd(d.costToday)}</div><div className="xsmall muted">stops at {fmtUsd(d.cfg.daily_llm_kill_usd)}</div></div>
            <div className="stat"><div className="k">Gain or loss</div><div className="v"><Delta value={d.pnl} kind="usd" unknownReason="not recorded yet" /></div><div className="xsmall muted">paper portfolio</div></div>
            <div className="stat"><div className="k">Cost as share of result</div><div className="v" style={{ fontSize: "var(--fs-16)" }}>{costVsPnl}</div></div>
          </div>
          <p className="xsmall muted" style={{ marginTop: 10 }}>Data feeds and hosting run on free plans ($0.00). The analyst&apos;s two hours each morning are the cost this replaces: see <Link href="/admin/roi">Cost and ROI</Link>.</p>
        </Card>

        <Card title="Rules kept" span="col-6" aside={<span className="xsmall muted">checked {d.reconcilerAt ? fmtIst(d.reconcilerAt) : "at every run"}</span>}>
          <ul className="rules">
            {ruleRows.map((x) => <li key={x.title}><span className={`ri${x.ok ? "" : " bad"}`} aria-hidden="true">{x.ok ? "✓" : "!"}</span><span>{x.title}</span><span className="xsmall muted">{x.ok ? "kept" : "NOT kept"} · {x.now}</span></li>)}
          </ul>
        </Card>
        <Card title="Your idea versus the rules" span="col-6">
          <p className="small">You suggested putting everything into whatever looks hottest. The committee chose rules instead. Here is the difference in one picture.</p>
          <div className="big-compare">
            <div>
              <div className="kpi-label">All into the hottest stock</div>
              <div className="meter-bar risk" aria-hidden="true"><span style={{ width: "100%" }} /></div>
              <div className="small"><b>100%</b> in one stock. One bad night can take a large part of the portfolio.</div>
            </div>
            <div>
              <div className="kpi-label">What the pilot does</div>
              <div className="meter-bar" aria-hidden="true"><span style={{ width: `${Math.max(1, d.largestPct)}%` }} /><i style={{ left: `${d.cfg.max_position_pct}%` }} /></div>
              <div className="small"><b>{d.positions.length ? `${d.largestPct.toFixed(1)}%` : "0%"}</b> in the largest stock now, never above {d.cfg.max_position_pct}%. Each buy needs its own news reason.</div>
            </div>
          </div>
          <p className="xsmall muted" style={{ marginTop: 10 }}>The trade-off: smaller wins on a hot day, but no single decision can wipe out the portfolio, and every trade can be explained later. More on the <Link href="/committee">Committee</Link> page.</p>
        </Card>

        <Card title="What we decided and why" span="col-6" empty={d.latest.length ? false : "No trades yet. Ideas are checked every US morning at about 18:30 IST; the first buys fill at the 20:00 IST open."} aside={<Link className="xsmall" href="/committee">All decisions</Link>}>
          <ul className="oneline">
            {d.latest.map((t) => (
              <li key={t.id}>
                <span className="mono" style={{ fontSize: "var(--fs-14)", fontWeight: 700 }}>{t.ticker}</span>
                <span>{t.text} <span className={`chip ${t.kind === "good" ? "good" : t.kind === "bad" ? "bad" : ""}`}>{t.kind === "good" ? "gain" : t.kind === "bad" ? (t.text.includes("NOT bought") ? "not bought" : "loss") : t.kind === "pending" ? "in progress" : "recorded"}</span></span>
              </li>
            ))}
          </ul>
        </Card>
        <Card title="Value over time" span="col-6" stale={staleText(s.asOf)} empty={s.curve.length < 2 ? "The line starts after the first US market day. Until then the value is the $100,000 start." : false}>
          <LineChart title="Portfolio return versus SPY since the pilot baseline, in percent" height={200} series={[{ name: "Portfolio", slot: 1, points: s.curve.map((p) => ({ x: p.t, y: p.portfolioPct, note: fmtUsd(p.equity) })) }, { name: "SPY", slot: 2, dashed: true, points: s.curve.map((p) => ({ x: p.t, y: p.spyPct })) }]} />
          <Expand summary="Show the numbers as a table">
            <TableWrap caption="Portfolio value at each snapshot">
              <thead><tr><th>Time</th><th className="r">Value</th><th className="r">Portfolio</th><th className="r">SPY</th></tr></thead>
              <tbody>{s.curve.map((p) => <tr key={p.t + p.label}><td>{p.label === "baseline" ? `${p.date} close (start)` : fmtIst(p.t)}</td><td className="r">{fmtUsd(p.equity)}</td><td className="r"><Delta value={p.portfolioPct} /></td><td className="r"><Delta value={p.spyPct} /></td></tr>)}</tbody>
            </TableWrap>
          </Expand>
        </Card>
      </div>
    </main>
  );
}
