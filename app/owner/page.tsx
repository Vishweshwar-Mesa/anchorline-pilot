import { loadOwner } from "@/lib/dashboard/data";
import { Delta, fmtIst, fmtUsd } from "../components/format";
import { LineChart } from "../components/charts";
import { SplitBar } from "../components/spark";
import { Card, Expand, Kpi, LoadError, TableWrap, TopBar, staleText } from "../components/ui";

export const revalidate = 30; // public pages: at most one database read per 30 s per page, so crawlers or refresh loops cannot starve the jobs
export const metadata = { title: "Owner summary - Anchorline Capital pilot" };

export default async function OwnerPage() {
  const r = await loadOwner();
  if (!r.ok) {
    return (
      <>
        <TopBar active="owner" />
        <main id="main"><div className="page-head"><h1>Owner summary</h1></div><LoadError error={r.error} loadedAt={r.loadedAt} /></main>
      </>
    );
  }
  const { summary: s, paragraph, positions } = r.data;
  const invested = positions.reduce((a, p) => a + (Number.isFinite(p.value) ? p.value : 0), 0);
  const cash = s.cash ?? Math.max(0, (s.equity ?? 100_000) - invested);
  return (
    <>
      <TopBar active="owner" updated={s.lastUpdated} />
      <main id="main" className="owner-screen">
        <div className="page-head">
          <h1>Owner summary</h1>
          <p className="muted small">Paper money only ($100,000 pretend). The full working view for the investment head is on the Karthik page.</p>
        </div>
        <div className="grid" style={{ marginBottom: 16 }}>
          <Kpi span="col-3" big label="Total value" value={<span className="num">{fmtUsd(s.equity ?? (s.curve.length ? null : 100_000))}</span>} note={s.asOf ? `as of ${fmtIst(s.asOf)}` : "starting value, first snapshot after the US open"} />
          <Kpi span="col-3" big label="Return" value={<Delta value={s.returnPct} unknownReason="no snapshot yet" />} note="vs $100,000" />
          <Kpi span="col-3" big label="Versus SPY" value={<Delta value={s.vsSpyPct} unknownReason="not known yet" />} note={`SPY ${s.spyReturnPct == null ? "not known yet" : `${s.spyReturnPct >= 0 ? "+" : ""}${s.spyReturnPct.toFixed(2)}%`}`} />
          <Kpi span="col-3" big label="Trades completed" value={<span className="num">{s.completed}<span className="muted small"> of {s.required}</span></span>} note={`${s.openCount} open${s.winRate == null ? "" : ` · ${s.winRate.toFixed(0)}% beat SPY`}`} />
        </div>
        <div className="grid">
          <Card title="In plain words" span="col-4">
            <p>{paragraph}</p>
            <h3 style={{ marginTop: 12 }}>Where the money is</h3>
            <SplitBar parts={[{ label: "In stocks", value: invested, slot: 1 }, { label: "Cash", value: cash, slot: 3 }]} />
          </Card>
          <Card title="Portfolio vs SPY" span="col-8" stale={staleText(s.asOf)} empty={s.curve.length < 2 ? "The line starts after the first US market day. Until then the value is the $100,000 start." : false}>
            <LineChart title="Portfolio return versus SPY since the pilot baseline, in percent" height={220} series={[{ name: "Portfolio", slot: 1, points: s.curve.map((p) => ({ x: p.t, y: p.portfolioPct, note: fmtUsd(p.equity) })) }, { name: "SPY", slot: 2, dashed: true, points: s.curve.map((p) => ({ x: p.t, y: p.spyPct })) }]} />
            <Expand summary="Show the numbers as a table">
              <TableWrap caption="Equity snapshots">
                <thead><tr><th>Time</th><th className="r">Value</th><th className="r">Portfolio</th><th className="r">SPY</th></tr></thead>
                <tbody>{s.curve.map((p) => <tr key={p.t + p.label}><td>{p.label === "baseline" ? `${p.date} close (start)` : fmtIst(p.t)}</td><td className="r">{fmtUsd(p.equity)}</td><td className="r"><Delta value={p.portfolioPct} /></td><td className="r"><Delta value={p.spyPct} /></td></tr>)}</tbody>
              </TableWrap>
            </Expand>
          </Card>
        </div>
      </main>
    </>
  );
}
