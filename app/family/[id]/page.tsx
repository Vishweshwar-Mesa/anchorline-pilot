import { notFound } from "next/navigation";
import { loadFamily } from "@/lib/dashboard/data";
import { Delta, fmtIst, fmtUsd } from "../../components/format";
import { HBars, LineChart } from "../../components/charts";
import { SplitBar } from "../../components/spark";
import { Card, Expand, Kpi, LoadError, TableWrap, TopBar, staleText } from "../../components/ui";

export const revalidate = 30; // public pages: at most one database read per 30 s per page, so crawlers or refresh loops cannot starve the jobs
export const metadata = { title: "Family 07 - Anchorline Capital pilot" };

/** One representative family (synthetic, ASSUMED share). Plain language, no costs, no scores, no internals. */
export default async function FamilyPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (id !== "07") notFound();
  const r = await loadFamily();
  if (!r.ok) {
    return (
      <>
        <TopBar active="family" />
        <main id="main"><div className="page-head"><h1>Your family&apos;s share</h1></div><LoadError error={r.error} loadedAt={r.loadedAt} /></main>
      </>
    );
  }
  const f = r.data;
  const gain = f.value == null ? null : f.value - f.startValue;
  return (
    <>
      <TopBar active="family" updated={f.lastUpdated} />
      <main id="main">
        <div className="page-head">
          <h1>Your family&apos;s share</h1>
          <p className="muted small">Family 07 (an example family). Your share is {f.sharePct.toFixed(2)}% of the pilot portfolio. This is a test with pretend money, not real savings, and not investment advice.</p>
        </div>
        <div className="grid" style={{ marginBottom: 16 }}>
          <Kpi span="col-4" big label="Value of your share" value={<span className="num">{fmtUsd(f.value ?? f.startValue)}</span>} note={f.value == null ? "starting value, first update after the US open" : `started at ${fmtUsd(f.startValue)}`} />
          <Kpi span="col-4" big label="Change since the start" value={<Delta value={gain} kind="usd" unknownReason="not recorded yet" />} note={<Delta value={f.returnPct} />} />
          <Kpi span="col-4" big label="Kept as cash" value={<span className="num">{fmtUsd(f.cash ?? (f.value == null ? f.startValue : null))}</span>} note={f.asOf ? `as of ${fmtIst(f.asOf)}` : "all cash until the first buy"} />
        </div>
        <div className="grid">
          <Card title="Your share over time" span="col-12" empty={f.curve.filter((p) => p.value != null).length < 2 ? `The line starts after the first US market day. Your share started at ${fmtUsd(f.startValue)}.` : false}>
            <LineChart title="Value of the family share in US dollars" unit="usd" zeroLine={false} height={200} series={[{ name: "Your share", slot: 1, points: f.curve.filter((p) => p.value != null).map((p) => ({ x: p.t, y: p.value as number })) }]} />
          </Card>
          <Card title="What your share holds" span="col-6" stale={staleText(f.positionsAt)}>
            <SplitBar parts={[{ label: "In companies", value: f.holdings.reduce((a, h) => a + (Number.isFinite(h.value) ? h.value : 0), 0), slot: 1 }, { label: "Cash", value: f.cash ?? f.startValue, slot: 3 }]} />
            {f.holdings.length ? (
              <>
                <HBars title="Your part of each holding in dollars" valueLabel={(v) => fmtUsd(v)} rows={f.holdings.map((h) => ({ label: h.ticker, value: h.value }))} />
                <Expand summary="Show as a table">
            <TableWrap caption="Your share of each holding">
              <thead><tr><th>Company</th><th className="r">Your part</th></tr></thead>
              <tbody>{f.holdings.map((h) => <tr key={h.ticker}><td className="mono">{h.ticker}</td><td className="r">{fmtUsd(h.value)}</td></tr>)}</tbody>
            </TableWrap>
                </Expand>
              </>
            ) : <div className="state">Nothing is held right now. Your share is all in cash.</div>}
          </Card>
          <Card title="What we did this week" span="col-6" empty={f.sentences.length ? false : "Nothing yet this week. When we buy or sell, it will be explained here in plain words."}>
            <ul className="list">{f.sentences.map((x, i) => <li key={i}><span className="xsmall muted">{fmtIst(x.t)}</span><br />{x.text}</li>)}</ul>
          </Card>
        </div>
      </main>
    </>
  );
}
