import { loadRoi } from "@/lib/dashboard/ops";
import { COST_FAMILIES } from "@/lib/dashboard/data";
import { FAMILY_CAPACITY } from "@/lib/dashboard/families";
import { Delta, fmtNum, fmtUsd } from "../../components/format";
import { Bullet, LineChart, StackedBars } from "../../components/charts";
import RoiModule from "../../components/RoiModule";
import { Card, Expand, Kpi, PageHead, TableWrap, loadFailed } from "../../components/ui";

export const revalidate = 30; // public pages: at most one database read per 30 s per page
export const metadata = { title: "Cost and ROI - Anchorline Capital Pilot" };

const TITLE = "Cost and ROI";
const small = (v: number | null) => (v == null ? "-" : v < 0.01 ? `$${v.toFixed(5)}` : v < 1 ? `$${v.toFixed(4)}` : fmtUsd(v));

export default async function RoiPage() {
  const r = await loadRoi();
  if (!r.ok) return <main id="main"><PageHead eyebrow="Admin" title={TITLE} />{loadFailed(r)}</main>;
  const d = r.data;
  const keys = ([{ key: COST_FAMILIES[0], slot: 1 }, { key: COST_FAMILIES[1], slot: 2 }, { key: COST_FAMILIES[2], slot: 3 }] as { key: string; slot: 1 | 2 | 3 }[]).filter((k) => d.series.some((row) => Number((row as any)[k.key] ?? 0) > 0));
  return (
    <main id="main">
      <PageHead eyebrow="Admin" title={TITLE} sub="What the system costs to run, what it saves, and the pilot's real numbers. Measured figures come from the database; assumptions are labelled and can be edited below." />
      <div className="grid" style={{ marginBottom: 16 }}>
        <Kpi span="col-3" label="AI spend so far" value={<span className="num">{fmtUsd(d.total)}</span>} note={`${fmtNum(d.calls)} model calls over ${d.days} day${d.days === 1 ? "" : "s"}`} />
        <Kpi span="col-3" label="Burn rate a day" value={<span className="num">{d.avgPerDay == null ? "-" : `$${d.avgPerDay.toFixed(3)}`}</span>} note={`highest day ${fmtUsd(d.maxDay)}`} />
        <Kpi span="col-3" label="Projected to 18 Dec" value={<span className="num">{d.projectedPilot == null ? "-" : fmtUsd(d.projectedPilot)}</span>} note={`${d.remaining} more trading day${d.remaining === 1 ? "" : "s"} at the burn rate`} />
        <Kpi span="col-3" label="Projected a year" value={<span className="num">{d.projectedYear == null ? "-" : fmtUsd(d.projectedYear)}</span>} note="burn rate x 252 trading days" />
      </div>

      <Card title="ROI model" id="roi" span="col-12">
        <p className="card-sub" style={{ margin: "-4px 0 12px" }}>Edit any input. Defaults are shown next to each one. The formula is under every result.</p>
        <RoiModule measuredModelDay={d.avgPerDay ?? 0} capacity={FAMILY_CAPACITY} />
      </Card>

      <div className="grid" style={{ marginTop: 16 }}>
        <Card title="The pilot's real numbers" span="col-6">
          <div className="stat-row" style={{ marginTop: 0 }}>
            <div className="stat"><div className="k">Portfolio gain or loss</div><div className="v"><Delta value={d.pnl} kind="usd" unknownReason="no snapshot yet" /></div></div>
            <div className="stat"><div className="k">Cost to run it</div><div className="v">{fmtUsd(d.total)}</div></div>
            <div className="stat"><div className="k">Cost to result</div><div className="v" style={{ fontSize: "var(--fs-16)" }}>{d.costToPnl == null ? "no gain or loss yet" : `${(d.costToPnl * 100).toFixed(2)}%`}</div></div>
          </div>
          <TableWrap caption="Cost per unit of work, from stored counts">
            <thead><tr><th>Per</th><th className="r">Count</th><th className="r">Cost each</th></tr></thead>
            <tbody>
              <tr><td>News item scored by the model</td><td className="r">{fmtNum(d.scoredItems)}</td><td className="r">{small(d.perItem)}</td></tr>
              <tr><td>Order sent</td><td className="r">{fmtNum(d.orders)}</td><td className="r">{small(d.perOrder)}</td></tr>
              <tr><td>Trade filled</td><td className="r">{fmtNum(d.filled)}</td><td className="r">{d.perFilled == null ? "- (none filled yet)" : small(d.perFilled)}</td></tr>
              <tr><td>Trade completed (bought and sold)</td><td className="r">{fmtNum(d.completed)}</td><td className="r">{d.perCompleted == null ? "- (none completed yet)" : small(d.perCompleted)}</td></tr>
            </tbody>
          </TableWrap>
        </Card>
        <Card title="Where the saved time can go" span="col-6">
          <ul className="list small">
            <li><b>Reviewing the AI&apos;s decisions.</b> Read the evening report and the committee page instead of reading the raw news.</li>
            <li><b>Client conversations.</b> More time for the 14 families today, and room to grow to {FAMILY_CAPACITY}.</li>
            <li><b>Risk review.</b> Check position sizes, the cash floor and the rejected ideas each week.</li>
            <li><b>Research.</b> Longer-term work the morning news rush leaves no time for.</li>
          </ul>
          <p className="xsmall muted">Scaling: the news is read and scored once for the whole book, so model cost does not grow with the number of families. Only the per-family pages and reports grow.</p>
        </Card>

        <Card title="Burn: spend per day by model" span="col-6" empty={d.series.length ? false : "No model calls recorded yet. The first ones run at the decide job (about 18:30 IST)."}>
          <StackedBars title="Model spend per US day by model family" rows={d.series} keys={keys} refLines={[{ value: d.alert, label: `alert $${d.alert}` }]} />
          <Expand summary="Show as a table">
            <TableWrap caption="Spend per US day">
              <thead><tr><th>US date</th><th className="r">Calls</th><th className="r">Spend</th></tr></thead>
              <tbody>{d.dayTotals.map((x) => <tr key={x.date}><td>{x.date}</td><td className="r">{fmtNum(x.calls)}</td><td className="r">{small(x.total)}</td></tr>)}</tbody>
            </TableWrap>
          </Expand>
        </Card>
        <Card title="Cumulative spend" span="col-6" empty={d.cumulative.length >= 2 ? false : d.cumulative.length === 1 ? `One day of spend so far: ${fmtUsd(d.cumulative[0].total)} on ${d.cumulative[0].date}. The line starts with the second day.` : "No spend recorded yet."}>
          <LineChart title="Cumulative model spend in US dollars" unit="usd" zeroLine height={200} series={[{ name: "Spend to date", slot: 1, points: d.cumulative.map((x) => ({ x: `${x.date}T21:00:00.000Z`, y: x.total })) }]} />
        </Card>
        <Card title="Headroom today" span="col-6">
          <p className="small">Today (US {d.today}): <b>{small(d.spendToday)}</b> spent. Alert at {fmtUsd(d.alert)}, hard stop at {fmtUsd(d.kill)} a day (model calls stop, exits still run).</p>
          <Bullet value={d.spendToday} alert={d.alert} kill={d.kill} label="Model spend today against the alert and kill limits" />
          <p className="xsmall muted">Headroom: {fmtUsd(Math.max(0, d.alert - d.spendToday))} to the alert, {fmtUsd(Math.max(0, d.kill - d.spendToday))} to the hard stop. Highest day so far {fmtUsd(d.maxDay)} ({((d.maxDay / d.kill) * 100).toFixed(0)}% of the stop).</p>
        </Card>
        <Card title="Spend by purpose" span="col-6" empty={d.purposes.length ? false : "No model calls recorded yet."}>
          <TableWrap caption="Model calls and spend by purpose">
            <thead><tr><th>Purpose</th><th className="r">Calls</th><th className="r">Spend</th><th className="r">Each</th></tr></thead>
            <tbody>{d.purposes.map((p) => <tr key={p.purpose}><td>{p.purpose === "triage" ? "first pass (every item)" : p.purpose === "thesis" ? "full analysis (best items)" : p.purpose === "email_parse" ? "reading Karthik's email" : p.purpose}</td><td className="r">{fmtNum(p.calls)}</td><td className="r">{small(p.cost)}</td><td className="r">{small(p.calls ? p.cost / p.calls : null)}</td></tr>)}</tbody>
          </TableWrap>
          <p className="xsmall muted" style={{ marginTop: 8 }}>Since 15 Dec 20:40 IST: Gemini Flash-Lite for the first pass and Gemini Flash for full analysis, Claude only as backup. Before that, Claude Haiku and Sonnet. Data feeds and hosting: $0.00 (free tiers).</p>
        </Card>
      </div>
    </main>
  );
}
