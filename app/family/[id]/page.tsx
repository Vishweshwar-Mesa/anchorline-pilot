import Link from "next/link";
import { notFound } from "next/navigation";
import { loadFamily } from "@/lib/dashboard/data";
import { FAMILIES, familyById } from "@/lib/dashboard/families";
import { Delta, fmtIst, fmtUsd } from "../../components/format";
import { HBars, LineChart } from "../../components/charts";
import { SplitBar } from "../../components/spark";
import { Card, Expand, Kpi, PageHead, TableWrap, loadFailed, staleText } from "../../components/ui";

export const revalidate = 30; // public pages: at most one database read per 30 s per page, so crawlers or refresh loops cannot starve the jobs
export const dynamicParams = false; // only the families in lib/dashboard/families.ts; anything else is the not-found page

export function generateStaticParams() {
  return FAMILIES.map((f) => ({ id: f.id }));
}

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return { title: `${familyById(id)?.label ?? "Family"} - Anchorline Capital Pilot` };
}

/** One family's share only. Plain language, no costs, no scores, no internals. */
export default async function FamilyPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const fam = familyById(id);
  if (!fam) notFound();
  const title = `${fam.label}: your share`;
  const r = await loadFamily(id);
  if (!r.ok) return <main id="main"><PageHead title={title} />{loadFailed(r)}</main>;
  const f = r.data;
  const value = f.value ?? f.startValue;
  const gain = f.value == null ? null : f.value - f.startValue;
  const inCompanies = f.holdings.reduce((a, h) => a + (Number.isFinite(h.value) ? h.value : 0), 0);
  const cash = f.cash ?? f.startValue;
  return (
    <main id="main">
      <PageHead
        eyebrow={`For: ${fam.representative}`}
        title={title}
        sub={<>{fam.label} owns {f.sharePct.toFixed(2)}% of the pilot portfolio (one of {f.familyCount} equal shares). This page shows only your family&apos;s part. Figures as of {fmtIst(f.asOf)}.</>}
      />
      <div className="grid" style={{ marginBottom: 16 }}>
        <Kpi span="col-4" big label="Value of your share" value={<span className="num">{fmtUsd(value)}</span>} note={f.value == null ? `starting value; first update after the US open` : `started at ${fmtUsd(f.startValue)}`} />
        <Kpi span="col-4" big label="Change since the start" value={<Delta value={gain} kind="usd" unknownReason="not recorded yet" />} note={<><Delta value={f.returnPct} unknownReason="not recorded yet" /> {f.spyReturnPct != null ? <span>· the market (SPY) {f.spyReturnPct >= 0 ? "+" : ""}{f.spyReturnPct.toFixed(2)}%</span> : null}</>} />
        <Kpi span="col-4" big label="Kept as cash" value={<span className="num">{fmtUsd(cash)}</span>} note={f.holdings.length ? "the rest is in the companies below" : "all in cash right now"} />
      </div>
      <div className="grid">
        <Card title="Your share over time" span="col-7" stale={staleText(f.asOf)} empty={f.curve.length < 2 ? `The line starts after the first US market day. Your share started at ${fmtUsd(f.startValue)}.` : false}>
          <LineChart title={`Value of the ${fam.label} share in US dollars`} unit="usd" zeroLine={false} height={200} series={[{ name: "Your share", slot: 1, points: f.curve.map((p) => ({ x: p.t, y: p.value })) }]} />
          <Expand summary="Show as a table">
            <TableWrap caption="Value of your share at each update">
              <thead><tr><th>Time</th><th className="r">Value</th></tr></thead>
              <tbody>{f.curve.map((p) => <tr key={p.t + p.label}><td>{p.label === "baseline" ? `${p.date} close (start)` : fmtIst(p.t)}</td><td className="r">{fmtUsd(p.value)}</td></tr>)}</tbody>
            </TableWrap>
          </Expand>
        </Card>
        <Card title="What your share holds" span="col-5" stale={staleText(f.positionsAt)}>
          <SplitBar parts={[{ label: "In companies", value: inCompanies, slot: 1 }, { label: "Cash", value: cash, slot: 3 }]} />
          {f.holdings.length ? (
            <>
              <HBars title="Your part of each holding in dollars" valueLabel={(v) => fmtUsd(v)} rows={f.holdings.map((h) => ({ label: h.ticker, value: h.value, note: `about ${h.qty.toFixed(2)} shares` }))} />
              <Expand summary="Show as a table">
                <TableWrap caption="Your share of each holding">
                  <thead><tr><th>Company</th><th className="r">Shares (your part)</th><th className="r">Value</th></tr></thead>
                  <tbody>{f.holdings.map((h) => <tr key={h.ticker}><td className="mono">{h.ticker}</td><td className="r">{h.qty.toFixed(2)}</td><td className="r">{fmtUsd(h.value)}</td></tr>)}</tbody>
                </TableWrap>
              </Expand>
            </>
          ) : <div className="state">Nothing is held right now, so your share is all cash. Buys happen at the US open (20:00 IST) when a news event passes every rule.</div>}
        </Card>
        <Card title="What we did and why" span="col-12" empty={f.trades.length ? false : "Nothing yet. When we buy or sell, it is explained here in plain words, with the news that caused it."}>
          <ul className="oneline">
            {f.trades.map((t) => (
              <li key={t.id}>
                <span className="mono" style={{ fontSize: "var(--fs-14)", fontWeight: 700 }}>{t.ticker}</span>
                <span>
                  <span className="xsmall muted">{fmtIst(t.at)}</span><br />
                  {t.plain}{" "}
                  {t.familyPnl != null ? <>Your family&apos;s part: <Delta value={t.familyPnl} kind="usd" />. </> : t.familyQty != null && t.status !== "not_filled" ? <>Your family&apos;s part: about {t.familyQty.toFixed(2)} shares. </> : null}
                  {t.url ? <a className="xsmall" href={t.url} target="_blank" rel="noopener noreferrer">Read the news<span className="sr-only"> (opens in a new tab)</span></a> : null}
                  {t.thesis ? <div className="xsmall muted">Why: {t.thesis}</div> : null}
                </span>
              </li>
            ))}
          </ul>
        </Card>
      </div>
      <p className="xsmall muted" style={{ marginTop: 16 }}>All {f.familyCount} families hold the same equal share of one shared portfolio. See <Link href="/families">all families</Link>.</p>
    </main>
  );
}
