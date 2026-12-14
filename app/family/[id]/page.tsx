import { notFound } from "next/navigation";
import { loadFamily } from "@/lib/dashboard/data";
import { Delta, fmtIst, fmtUsd } from "../../components/format";
import { Card, Kpi, LoadError, TableWrap, TopBar, staleText } from "../../components/ui";

export const dynamic = "force-dynamic";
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
          <Kpi span="col-4" big label="Value of your share" value={<span className="num">{fmtUsd(f.value)}</span>} note={f.value == null ? "not recorded yet" : `started at ${fmtUsd(f.startValue)}`} />
          <Kpi span="col-4" big label="Change since the start" value={<Delta value={gain} kind="usd" unknownReason="not recorded yet" />} note={<Delta value={f.returnPct} />} />
          <Kpi span="col-4" big label="Kept as cash" value={<span className="num">{fmtUsd(f.cash)}</span>} note={`as of ${fmtIst(f.asOf)}`} />
        </div>
        <div className="grid">
          <Card title="What your share holds" span="col-6" stale={staleText(f.positionsAt)} empty={f.holdings.length ? false : "Nothing is held right now. Your share is all in cash."}>
            <TableWrap caption="Your share of each holding">
              <thead><tr><th>Company</th><th className="r">Your part</th></tr></thead>
              <tbody>{f.holdings.map((h) => <tr key={h.ticker}><td className="mono">{h.ticker}</td><td className="r">{fmtUsd(h.value)}</td></tr>)}</tbody>
            </TableWrap>
          </Card>
          <Card title="What we did this week" span="col-6" empty={f.sentences.length ? false : "Nothing yet this week. When we buy or sell, it will be explained here in plain words."}>
            <ul className="list">{f.sentences.map((x, i) => <li key={i}><span className="xsmall muted">{fmtIst(x.t)}</span><br />{x.text}</li>)}</ul>
          </Card>
        </div>
      </main>
    </>
  );
}
