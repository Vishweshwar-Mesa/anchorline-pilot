import { loadOwner } from "@/lib/dashboard/data";
import { Delta, fmtIst, fmtUsd } from "../components/format";
import { LineChart } from "../components/LineChart";
import { Card, Expand, Kpi, LoadError, TableWrap, TopBar, staleText } from "../components/ui";

export const dynamic = "force-dynamic";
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
  const { summary: s, paragraph } = r.data;
  return (
    <>
      <TopBar active="owner" updated={s.lastUpdated} />
      <main id="main" className="owner-screen">
        <div className="page-head"><h1>Owner summary</h1></div>
        <div className="grid" style={{ marginBottom: 16 }}>
          <Kpi label="Total value" value={<span className="num">{fmtUsd(s.equity)}</span>} note={`as of ${fmtIst(s.asOf)}`} />
          <Kpi label="Return" value={<Delta value={s.returnPct} unknownReason="no snapshot yet" />} note="vs $100,000" />
          <Kpi label="SPY same period" value={<Delta value={s.spyReturnPct} unknownReason="SPY baseline not recorded" />} />
          <Kpi label="Versus SPY" value={<Delta value={s.vsSpyPct} unknownReason="not known yet" />} />
          <Kpi label="Win rate vs SPY" value={<span className="num">{s.winRate == null ? "-" : `${s.winRate.toFixed(0)}%`}</span>} note={s.winRate == null ? "no closed trade yet" : `${s.wins} wins`} />
          <Kpi label="Trades completed" value={<span className="num">{s.completed} of {s.required}</span>} note={`${s.openCount} open`} />
        </div>
        <div className="grid">
          <Card title="Status" span="col-4"><p>{paragraph}</p></Card>
          <Card title="Equity curve vs SPY" span="col-8" stale={staleText(s.asOf)}>
            <LineChart title="Portfolio return versus SPY since the pilot baseline, in percent" height={200} series={[{ name: "Portfolio", points: s.curve.map((p) => ({ x: p.t, y: p.portfolioPct })) }, { name: "SPY", dashed: true, points: s.curve.map((p) => ({ x: p.t, y: p.spyPct })) }]} />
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
