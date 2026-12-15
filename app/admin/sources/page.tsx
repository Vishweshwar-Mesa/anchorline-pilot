import { loadSources } from "@/lib/dashboard/ops";
import { Delta, fmtIst } from "../../components/format";
import { Dumbbell } from "../../components/charts";
import { Card, Expand, PageHead, TableWrap, loadFailed } from "../../components/ui";

export const revalidate = 30; // public pages: at most one database read per 30 s per page
export const metadata = { title: "Sources and learning - Anchorline Capital Pilot" };

const TITLE = "Sources and learning";

export default async function SourcesPage() {
  const r = await loadSources();
  if (!r.ok) return <main id="main"><PageHead eyebrow="Admin" title={TITLE} />{loadFailed(r)}</main>;
  const d = r.data;
  const srcHist = d.history.filter((h) => h.kind === "source");
  return (
    <main id="main">
      <PageHead eyebrow="Admin" title={TITLE} sub="Which news sources the system reads, how far it trusts each one, and how that trust moves after each completed trade." aside={d.loop ? <span className={`chip ${d.loop.status === "failing" ? "bad" : d.loop.status === "ok" ? "good" : ""}`}>learning loop {d.loop.status.replace("_", " ")}</span> : <span className="chip">learning loop: waits for the first completed trade</span>} />
      <div className="grid">
        <Card title="Trust per source: start to now" span="col-7" empty={d.sources.length ? false : "No sources configured."}>
          <Dumbbell title="Source trust: starting value to current value" floor={0.3} rows={d.sources.map((x) => ({ label: x.name, from: x.prior, to: x.trust, note: `${x.n} trades, ${x.wins} wins` }))} />
          <p className="xsmall muted" style={{ marginTop: 8 }}>trust = (prior x 6 + wins) / (6 + trades). A win beats SPY over the same holding period. Below 0.30 a source is ignored for buys. {d.loop?.detail ?? ""}</p>
        </Card>
        <Card title="How learning works" span="col-5">
          <ol className="list small">
            <li>Every buy records which source and which event type it came from.</li>
            <li>When the trade closes, settle compares its return with SPY over the same days.</li>
            <li>A win moves the source&apos;s trust up, a loss moves it down. Six imaginary trades at the starting trust keep one result from swinging it.</li>
            <li>Trust is a quarter of every future score, so a source that keeps losing gets fewer trades, and below 0.30 none.</li>
            <li>Karthik can block any source by email, for example &quot;block finnhub&quot; (the <span className="mono">source_blocklist</span> condition).</li>
          </ol>
        </Card>
        <Card title="Feeds and today's yield" span="col-12" aside={<span className="xsmall muted">{d.day ? `US ${d.day}` : "no decide run yet"}</span>}>
          <TableWrap caption="Each source: trust, results, last fetch and how many of today's ideas came from it">
            <thead><tr><th>Source</th><th>Kind</th><th className="r">Start</th><th className="r">Trust now</th><th className="r">Trades</th><th className="r">Wins</th><th>Last fetch</th><th className="r">Ideas today</th><th className="r">Passed screen</th><th className="r">Scored</th><th className="r">Accepted</th></tr></thead>
            <tbody>
              {d.sources.map((x) => (
                <tr key={x.id}>
                  <td className="small">{x.name}<div className="mono muted">{x.id}{x.enabled ? "" : " (disabled)"}</div></td>
                  <td className="xsmall">{x.kind}</td>
                  <td className="r">{x.prior.toFixed(2)}</td>
                  <td className="r">{x.trust.toFixed(3)}{x.trust < 0.3 ? <div className="chip warn">ignored</div> : null}</td>
                  <td className="r">{x.n}</td>
                  <td className="r">{x.wins}</td>
                  <td className="xsmall">{x.fetchStatus ? <span className={`chip ${x.fetchStatus === "ok" ? "good" : "warn"}`}>{x.fetchStatus}</span> : "-"} {fmtIst(x.fetchAt)}<div className="muted">{x.fetchNote ?? ""}</div></td>
                  <td className="r">{x.today?.total ?? 0}</td>
                  <td className="r">{x.today?.screened ?? 0}</td>
                  <td className="r">{x.today?.scored ?? 0}</td>
                  <td className="r">{x.today?.accepted ?? 0}</td>
                </tr>
              ))}
            </tbody>
          </TableWrap>
        </Card>
        <Card title="Trust by event type" span="col-6">
          <Expand summary={`Show all ${d.events.length} event types`}>
            <TableWrap caption="Starting and current trust per event type">
              <thead><tr><th>Event type</th><th className="r">Start</th><th className="r">Now</th><th className="r">Trades</th><th className="r">Wins</th></tr></thead>
              <tbody>{d.events.map((e) => <tr key={e.type}><td className="mono">{e.type}</td><td className="r">{e.prior.toFixed(2)}</td><td className="r">{e.trust.toFixed(3)}</td><td className="r">{e.n}</td><td className="r">{e.wins}</td></tr>)}</tbody>
            </TableWrap>
          </Expand>
          <p className="xsmall muted" style={{ marginTop: 8 }}>Event priors are 15% of every score and learn the same way as sources.</p>
        </Card>
        <Card title="Every trust change" span="col-6" empty={srcHist.length ? false : "No trust changes yet. Weights move after the first completed trade is settled (about 03:30 IST)."}>
          <TableWrap caption="Each trust change with the result that caused it">
            <thead><tr><th>Time</th><th>Source</th><th className="r">Before</th><th className="r">After</th><th>Result vs SPY</th></tr></thead>
            <tbody>{srcHist.map((h) => <tr key={h.id}><td className="nowrap xsmall">{fmtIst(h.at)}</td><td className="xsmall">{h.entity}</td><td className="r">{h.before.toFixed(3)}</td><td className="r">{h.after.toFixed(3)}</td><td><Delta value={h.excess} unknownReason="not recorded" /> {h.win == null ? "" : h.win ? "win" : "loss"}</td></tr>)}</tbody>
          </TableWrap>
        </Card>
      </div>
    </main>
  );
}
