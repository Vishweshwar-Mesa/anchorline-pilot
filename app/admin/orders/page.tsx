import Link from "next/link";
import { loadOrders } from "@/lib/dashboard/ops";
import { etClock } from "@/lib/dashboard/ops";
import { fmtIst, fmtUsd } from "../../components/format";
import { Card, Expand, Kpi, PageHead, TableWrap, loadFailed } from "../../components/ui";

export const revalidate = 30; // public pages: at most one database read per 30 s per page
export const metadata = { title: "Orders - Anchorline Capital Pilot" };

const TITLE = "Orders";
const statusChip = (s: string) => (s === "filled" ? "good" : ["expired", "canceled", "cancelled", "rejected", "error"].includes(s) ? "bad" : ["new", "accepted", "submitted", "pending_new", "partially_filled"].includes(s) ? "warn" : "");

export default async function OrdersPage() {
  const r = await loadOrders();
  if (!r.ok) return <main id="main"><PageHead eyebrow="Admin" title={TITLE} />{loadFailed(r)}</main>;
  const d = r.data;
  const filled = d.rows.filter((o) => o.status === "filled").length;
  const est = d.rows.filter((o) => o.side === "buy").reduce((a, o) => a + (o.estValue ?? 0), 0);
  const incident = d.rows.filter((o) => o.diagnosis?.incident);
  return (
    <main id="main">
      <PageHead eyebrow="Admin" title={TITLE} sub="Every order sent to the Alpaca paper account, joined with its trade: what was sent, when, what happened, and why it was placed. Times in IST and US Eastern (ET)." />
      <div className="grid" style={{ marginBottom: 16 }}>
        <Kpi span="col-3" label="Orders sent" value={<span className="num">{d.rows.length}</span>} note={d.rows.length ? `${d.counts.map((c) => `${c.count} ${c.status}`).join(" · ")}` : "none yet"} />
        <Kpi span="col-3" label="Filled" value={<span className="num">{filled}</span>} note={`of ${d.rows.length}`} />
        <Kpi span="col-3" label="Did not fill or failed" value={<span className="num">{d.failed}</span>} note={d.failed ? "diagnosis below each one" : "none"} />
        <Kpi span="col-3" label="Buy value sent (estimate)" value={<span className="num">{fmtUsd(est)}</span>} note="quantity x price at decision time" />
      </div>

      {incident.length ? (
        <section className="diag incident" style={{ marginBottom: 16 }} aria-labelledby="inc-h">
          <h2 id="inc-h" style={{ fontSize: "var(--fs-16)", marginBottom: 6 }}>Incident 15 Dec 2026: three buys expired at the open, unfilled</h2>
          <p className="small">On 15 Dec three buys ({incident.map((o) => `${o.ticker} ${o.qty}`).join(", ")}) were sent at 08:22 ET as market-on-open orders (time in force <span className="mono">opg</span>). The Alpaca paper account expired all three at 09:30-09:32 ET with no fill, although the stocks traded normally (RYTM about $127, KOD about $126, TSLA about $377).</p>
          <dl className="kv small">
            <dt>Cause</dt><dd>Paper accounts simulate opening-auction orders and can let them lapse. The orders were valid, the cash was there, and every rule had passed.</dd>
            <dt>Fix shipped</dt><dd>Buys are now market DAY orders queued before 09:30 ET, which fill at the open. The mock broker refuses opg and cls orders, so the deploy-gate evals fail if auction orders come back.</dd>
            <dt>Recorded as</dt><dd>NOT bought. No position, no P&amp;L, nothing invented. They do not count as completed trades.</dd>
          </dl>
        </section>
      ) : null}

      <Card title="Every order" empty={d.rows.length ? false : "No orders yet. Buys are queued by the decide run (about 18:30 IST) and fill at the US open (20:00 IST)."} aside={<span className="xsmall muted">newest first</span>}>
        <TableWrap caption="Orders with their trade, timing, value, status and result">
          <thead>
            <tr><th>Ticker</th><th>Side / purpose</th><th className="r">Qty</th><th>Type / TIF</th><th>Sent</th><th className="r">Est. value</th><th>Status</th><th className="r">Filled</th><th>Ids</th><th className="r">Score</th><th className="r">Log events</th></tr>
          </thead>
          <tbody>
            {d.rows.map((o) => (
              <tr key={o.id}>
                <td className="mono" style={{ fontSize: "var(--fs-14)", fontWeight: 700 }}>{o.ticker}</td>
                <td>{o.side}<div className="xsmall muted">{o.purpose}</div></td>
                <td className="r">{o.qty}</td>
                <td className="nowrap">{o.orderType}<div className="xsmall muted">{o.tif}{o.orderClass ? ` · ${o.orderClass}` : ""}</div></td>
                <td className="nowrap xsmall">{fmtIst(o.submittedAt)}<div className="muted">{etClock(o.submittedAt)}</div></td>
                <td className="r">{fmtUsd(o.estValue)}<div className="xsmall muted">at {o.refPrice == null ? "-" : `$${o.refPrice.toFixed(2)}`}</div></td>
                <td><span className={`chip ${statusChip(o.status)}`}>{o.status}</span>{o.statusReason ? <div className="xsmall muted">{o.statusReason}</div> : null}<div className="xsmall muted">trade: {o.trade?.status ?? "-"}</div></td>
                <td className="r">{o.filledQty ?? 0}<div className="xsmall muted">{o.filledPrice == null ? "no fill" : `at $${o.filledPrice.toFixed(2)}`}</div></td>
                <td className="xsmall"><span className="mono">{o.brokerId ?? "no broker id"}</span><div className="mono muted" style={{ maxWidth: 220, overflowWrap: "anywhere" }}>{o.clientOrderId}</div></td>
                <td className="r">{o.trade?.score == null ? "-" : o.trade.score.toFixed(3)}<div className="xsmall muted">min {o.trade?.minScore ?? "-"}</div></td>
                <td className="r"><Link href={`/admin/logs?job=${o.purpose === "entry" ? "decide" : "after-open"}`}>{o.eventCount}</Link></td>
              </tr>
            ))}
          </tbody>
        </TableWrap>
      </Card>

      <h2 className="section-title">Order details</h2>
      <div className="stack">
        {d.rows.map((o) => (
          <article key={o.id} className="decision">
            <div className="decision-head">
              <div><span className="mono" style={{ fontSize: "var(--fs-20)", fontWeight: 700 }}>{o.ticker}</span> <span className="small">{o.side} {o.qty} · {o.orderType}/{o.tif}</span></div>
              <span className={`chip ${statusChip(o.status)}`}>{o.status}</span>
            </div>
            {o.trade ? (
              <div className="small">
                <b>Why:</b> {o.trade.url ? <a href={o.trade.url} target="_blank" rel="noopener noreferrer">{o.trade.headline}<span className="sr-only"> (opens in a new tab)</span></a> : o.trade.headline} <span className="xsmall muted">· {o.trade.source} · score {o.trade.score?.toFixed(3) ?? "-"} vs {o.trade.minScore ?? "-"}</span>
                <Expand summary="Full written reason"><div className="reason">{o.trade.reason}</div></Expand>
              </div>
            ) : <div className="state">The trade for this order was not found.</div>}
            <div className="decision-grid">
              <div>
                <h3>Status timeline</h3>
                <ol className="timeline-mini">{o.timeline.map((t, k) => <li key={k}><span className="nowrap">{fmtIst(t.at)}<br /><span className="muted">{etClock(t.at)}</span></span><span>{t.label}</span></li>)}</ol>
              </div>
              <div>
                <h3>Numbers</h3>
                <dl className="kv small">
                  <dt>Reference price</dt><dd>{o.refPrice == null ? "-" : `$${o.refPrice.toFixed(2)}`} <span className="xsmall muted">({o.refBasis})</span></dd>
                  <dt>Estimated value</dt><dd>{fmtUsd(o.estValue)}</dd>
                  <dt>Filled</dt><dd>{o.filledQty ?? 0} shares{o.filledPrice != null ? ` at $${o.filledPrice.toFixed(2)}` : ""}</dd>
                  <dt>Broker id</dt><dd className="mono">{o.brokerId ?? "-"}</dd>
                  <dt>Client order id</dt><dd className="mono">{o.clientOrderId}</dd>
                  <dt>Related log events</dt><dd>{o.eventCount}</dd>
                </dl>
              </div>
            </div>
            {o.diagnosis ? (
              <div className={`diag${o.diagnosis.incident ? " incident" : ""}`} role="note">
                <h3>Diagnosis: {o.diagnosis.title}</h3>
                <dl className="kv small">
                  <dt>What happened</dt><dd>{o.diagnosis.what}</dd>
                  <dt>Cause</dt><dd>{o.diagnosis.cause}</dd>
                  <dt>Fix</dt><dd>{o.diagnosis.fix}</dd>
                </dl>
              </div>
            ) : null}
          </article>
        ))}
        {d.rows.length ? null : <div className="state">No orders yet.</div>}
      </div>
    </main>
  );
}
