import Link from "next/link";
import { loadDecisions, type DecisionRecord } from "@/lib/dashboard/ops";
import { fmtIst, fmtUsd } from "../components/format";
import { Card, Expand, PageHead, Progress, TableWrap, loadFailed } from "../components/ui";

export const revalidate = 30; // public pages: at most one database read per 30 s per page
export const metadata = { title: "Committee - Anchorline Capital Pilot" };

const TITLE = "Committee: why each trade was made";
const pct = (v: number | null | undefined, d = 2) => (v == null ? "-" : v.toFixed(d));

function Record({ r, band, baseMin }: { r: DecisionRecord; band: { minPct: number; maxPct: number }; baseMin: number }) {
  const failed = r.checks.filter((c) => !c.pass);
  const passed = r.checks.length - failed.length;
  const chip = r.kind === "trade" ? (r.outcomeKind === "good" ? "good" : r.outcomeKind === "bad" ? "bad" : "") : "warn";
  const i = r.inputs;
  return (
    <article className="decision" aria-label={`${r.ticker} ${r.kind === "trade" ? "trade" : "rejected idea"}`}>
      <div className="decision-head">
        <div>
          <span className="mono" style={{ fontSize: "var(--fs-20)", fontWeight: 700 }}>{r.ticker}</span>{" "}
          <span className={`chip ${r.kind === "trade" ? "good" : ""}`}>{r.kind === "trade" ? "traded" : "not traded"}</span>{" "}
          <span className="xsmall muted">US {r.tradeDate}</span>
        </div>
        <span className={`chip ${chip}`}>{r.kind === "trade" ? (r.outcomeKind === "bad" ? "did not complete" : r.outcomeKind === "pending" ? "in progress" : r.outcomeKind === "good" ? "beat SPY" : "recorded") : `${failed.length} rule${failed.length === 1 ? "" : "s"} failed`}</span>
      </div>
      <div className="small"><b>The news:</b> {r.url ? <a href={r.url} target="_blank" rel="noopener noreferrer">{r.headline ?? "news item"}<span className="sr-only"> (opens in a new tab)</span></a> : r.headline ?? "-"} <span className="xsmall muted">· {r.source ?? "-"} · published {fmtIst(r.publishedAt)}</span></div>
      <div className="decision-grid">
        <div>
          <h3>What the AI said</h3>
          {r.ai ? (
            <>
              <dl className="kv">
                <dt>Event</dt><dd>{r.ai.eventType ?? "-"}{r.ai.specificEvent === false ? " (not a specific event)" : ""}</dd>
                <dt>Direction</dt><dd>{r.ai.direction ?? "-"}</dd>
                <dt>Materiality</dt><dd>{pct(r.ai.materiality)}</dd>
                <dt>Confidence</dt><dd>{pct(r.ai.confidence)}</dd>
                <dt>Reaction in 1-3 days</dt><dd>{r.ai.expectedReaction == null ? "-" : r.ai.expectedReaction ? "expected" : "not expected"}</dd>
                {r.ai.unsure ? <><dt>Unsure</dt><dd className="lvl warn">{r.ai.unsureReason ?? "yes"}</dd></> : null}
              </dl>
              {r.ai.thesis.length ? <Expand summary="Thesis in full"><ul className="list small">{r.ai.thesis.map((t, k) => <li key={k}>{t}</li>)}</ul></Expand> : null}
              {r.ai.riskFlags.length ? <div className="xsmall muted" style={{ marginTop: 6 }}>Risks flagged: {r.ai.riskFlags.join(", ")}</div> : null}
            </>
          ) : <div className="state">No model analysis was stored for this item.</div>}
        </div>
        <div>
          <h3>Score versus threshold</h3>
          <div className="small"><b className="num">{pct(r.score, 3)}</b> against a minimum of <b className="num">{pct(r.minScore)}</b>: {r.score != null && r.minScore != null ? (r.score >= r.minScore ? "above" : "below") : "-"}{r.minScore != null && r.minScore < baseMin ? <span className="xsmall muted"> (bar lowered from {baseMin} by the pace controller that day; floor 0.50)</span> : null}</div>
          <div className="scorebar" aria-hidden="true" style={{ margin: "8px 0" }}><span style={{ width: `${Math.min(100, (r.score ?? 0) * 100)}%` }} /><i style={{ left: `${(r.minScore ?? 0) * 100}%` }} /></div>
          {i ? <div className="math">0.35 x {pct(i.materiality)} + 0.25 x {pct(i.confidence)} + 0.25 x trust {pct(i.sourceTrust)} + 0.15 x event prior {pct(i.eventPrior)}</div> : <div className="xsmall muted">Score inputs not stored.</div>}
          <div className="xsmall muted" style={{ marginTop: 6 }}>Weights are fixed in code. The AI supplies materiality and confidence; trust and priors are learned from results.</div>
        </div>
        <div>
          <h3>{r.kind === "trade" ? "Size and exit" : "Why not traded"}</h3>
          {r.kind === "trade" ? (
            <>
              {r.size ? <p className="small">{r.size.qty} shares, {r.size.pct}% of the portfolio (about {fmtUsd(r.size.estNotional)} with a 5% price buffer); cash after about {fmtUsd(r.size.cashAfter)}.</p> : <p className="small">Size not stored.</p>}
              <p className="xsmall muted">Sizing band {band.minPct}% to {band.maxPct}%: a score just above the minimum gets {band.minPct}%, a perfect score {band.maxPct}%. Never above the cap, never below the cash floor.</p>
              <p className="small">{r.plannedExit}</p>
            </>
          ) : (
            <p className="small">{r.rejectReason ?? r.outcome}</p>
          )}
        </div>
      </div>
      <div>
        <Expand summary={`Every rule check: ${passed} passed, ${failed.length} failed`}>
          {r.checks.length ? (
            <ul className="checks">{r.checks.map((c) => <li key={c.name} className={c.pass ? "pass" : "fail"}><b>{c.pass ? "PASS" : "FAIL"}</b><span><span className="mono">{c.name}</span>: {c.detail}</span></li>)}</ul>
          ) : <div className="state">This idea stopped before the risk gate, so no rule checks were run.</div>}
        </Expand>
      </div>
      <div className={`small ${r.outcomeKind === "bad" ? "loss" : ""}`}><b>Outcome:</b> {r.outcome}</div>
    </article>
  );
}

const TRADEOFFS = [
  { t: "Rules over the hottest stock", p: "Mr Anand wanted everything in whatever looks hottest. One stock can fall 20% overnight; with all the money in it, that is 20% of the portfolio gone.", c: "Chose: many small, news-backed positions. Gave up: the big win on a hot day." },
  { t: "At most 10% in one stock", p: "The committee's biggest fear is one bad decision wiping out the portfolio. A 10% cap means even a stock that halves costs at most 5%.", c: "Chose: cap 10%, buys sized 5% to 8%. Gave up: bigger bets on the best ideas." },
  { t: "Sell within days, now 1 day", p: "Each buy is tied to one news event; its effect fades in days. The brief allows up to three trading days. On 15 Dec the owner chose to push for 20 trades: hold one day and sell at that day's close (conditions version 2).", c: "Chose: 1-day hold, which frees cash and slots daily. Gave up: moves that take longer than a day." },
  { t: "Quality over reaching 20", p: "At least 20 completed trades are wanted, but a trade without a good reason is worse than none. The pace controller may lower the score bar to 0.50 at most, never further, and never invents a reason.", c: "Chose: evidence first. Gave up: certainty of reaching 20 after the late start." },
  { t: "A quiet day is allowed", p: "If no news passes every rule, nothing is bought, and the evening report still goes out and says so.", c: "Chose: no trade over a weak trade." },
  { t: "Cash floor", p: "At least 15% always stays in cash, checked before each order with a 5% price buffer, so the portfolio can never run out of cash.", c: "Chose: some money always idle. Gave up: a little return." },
];

export default async function CommitteePage() {
  const r = await loadDecisions();
  if (!r.ok) return <main id="main"><PageHead title={TITLE} />{loadFailed(r)}</main>;
  const d = r.data;
  const trades = d.records.filter((x) => x.kind === "trade");
  const rejected = d.records.filter((x) => x.kind === "rejected");
  const byEmail = d.changes.filter((c) => c.source === "email");
  return (
    <main id="main">
      <PageHead eyebrow="Committee" title={TITLE} sub="Every trade as a decision record: the news, what the AI said, the score against the bar, every rule check, the size and exit, and the outcome. Then the best ideas that were not traded, and why." />
      <div className="grid" style={{ marginBottom: 16 }}>
        <div className="col-4"><Progress {...d.progress} /></div>
        <Card title="The rules in force now" span="col-8">
          <dl className="kv">
            <dt>Score bar</dt><dd>{d.cfg.min_score} (the pace controller may lower it to 0.50 at most)</dd>
            <dt>Position cap</dt><dd>{d.cfg.max_position_pct}% per stock; buys sized {d.band.minPct}% to {d.band.maxPct}%</dd>
            <dt>Cash floor</dt><dd>{d.cfg.cash_reserve_pct}% of the portfolio</dd>
            <dt>Hold</dt><dd>{d.cfg.max_hold_days} trading day{d.cfg.max_hold_days === 1 ? "" : "s"}; stop {d.cfg.stop_pct}%, take-profit {d.cfg.take_profit_pct}%</dd>
            <dt>New buys</dt><dd>at most {d.cfg.max_new_entries_per_day} a day</dd>
            <dt>Version</dt><dd>conditions version {d.cfg.version ?? "-"}; history below</dd>
          </dl>
        </Card>
      </div>

      <h2 className="section-title">Trade-offs we made</h2>
      <div className="tradeoffs">
        {TRADEOFFS.map((x) => <article key={x.t}><h3>{x.t}</h3><p>{x.p}</p><div className="chose">{x.c}</div></article>)}
      </div>

      <h2 className="section-title">Trades ({trades.length})</h2>
      {trades.length ? trades.map((x) => <Record key={x.id} r={x} band={d.band} baseMin={d.cfg.min_score} />) : <div className="state">No trades yet. Ideas are checked every US morning at about 18:30 IST.</div>}

      <h2 className="section-title">Best ideas not traded ({rejected.length} shown of {d.rejectedCount})</h2>
      <p className="small muted">The highest-scoring ideas that reached the AI&apos;s full analysis or the risk gate, up to 15 per day. Each one failed at least one rule; the failed rules are listed.</p>
      {rejected.length ? (
        <Expand summary={`Show the ${rejected.length} decision records`}>
          {rejected.map((x) => <Record key={x.id} r={x} band={d.band} baseMin={d.cfg.min_score} />)}
        </Expand>
      ) : <div className="state">No rejected ideas reached the risk gate yet.</div>}

      <div className="grid" style={{ marginTop: 24 }}>
        <Card title="Conditions changed (by email or by decision)" span="col-7" empty={d.changes.length ? false : "No conditions recorded yet. Defaults apply from the first run."}>
          <TableWrap caption="Every version of the pilot conditions">
            <thead><tr><th className="r">Version</th><th>From</th><th>By</th><th>Change</th></tr></thead>
            <tbody>
              {d.changes.map((c) => (
                <tr key={c.version}>
                  <td className="r">{c.version}</td>
                  <td className="nowrap xsmall">{fmtIst(c.at)}</td>
                  <td className="xsmall">{c.source === "email" ? "Karthik, by email" : c.source === "system" ? "owner decision" : "defaults"}</td>
                  <td className="xsmall">{c.changes.length ? c.changes.map((x) => <div key={x.key}><span className="mono">{x.key}</span>: {x.from} to {x.to}</div>) : null}<div className="muted">{c.note ?? ""}</div></td>
                </tr>
              ))}
            </tbody>
          </TableWrap>
          <p className="xsmall muted" style={{ marginTop: 8 }}>{byEmail.length ? `${byEmail.length} change(s) came from Karthik's verified email.` : "No change has come from Karthik by email yet. Version 2 was an owner decision on 15 Dec: push for 20 trades."}</p>
        </Card>
        <Card title="Karthik's emails and what was done" span="col-5" empty={d.emailOutcomes.length ? false : "No verified email from Karthik yet. Only his address with a passing signature check is ever acted on."}>
          <ul className="oneline">
            {d.emailOutcomes.map((e) => (
              <li key={e.id}><span className={`chip ${e.status === "applied" ? "good" : e.status === "unsure" ? "warn" : "bad"}`}>{e.status === "applied" ? "applied" : e.status === "unsure" ? "unsure" : "NOT applied"}</span><span><span className="xsmall muted">{fmtIst(e.at)}</span><br />{e.subject}<div className="xsmall muted">{e.outcome}</div></span></li>
            ))}
          </ul>
        </Card>
      </div>
      <p className="xsmall muted" style={{ marginTop: 16 }}>Order-level detail for each trade is on <Link href="/admin/orders">Orders</Link>; the learning from results is on <Link href="/admin/sources">Sources and learning</Link>.</p>
    </main>
  );
}
