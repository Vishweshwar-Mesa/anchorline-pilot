import { loadKarthik, KarthikData } from "@/lib/dashboard/data";
import { Delta, fmtIst, fmtNum, fmtPct, fmtUsd } from "../components/format";
import { LineChart } from "../components/LineChart";
import { Card, Expand, Kpi, LoadError, TableWrap, TopBar, staleText } from "../components/ui";

export const dynamic = "force-dynamic";
export const metadata = { title: "Karthik view - Anchorline Capital pilot" };

const STATUS_LABEL: Record<string, string> = {
  planned: "planned",
  entry_submitted: "buy queued, not filled yet",
  open: "held",
  exit_submitted: "sell queued, not filled yet",
  closed: "closed",
  not_filled: "NOT bought (order not filled)",
  rejected: "NOT bought (order refused)",
  cancelled: "cancelled",
};

export default async function KarthikPage() {
  const r = await loadKarthik();
  if (!r.ok) {
    return (
      <>
        <TopBar active="karthik" />
        <main id="main">
          <div className="page-head"><h1>Karthik: every trade and why</h1></div>
          <LoadError error={r.error} loadedAt={r.loadedAt} />
        </main>
      </>
    );
  }
  const d = r.data;
  const s = d.summary;
  const stale = staleText(s.asOf);
  return (
    <>
      <TopBar active="karthik" updated={s.lastUpdated} />
      <main id="main">
        <div className="page-head">
          <h1>Karthik: every trade and why</h1>
          <p className="muted small">Conditions version {d.version ?? "-"}. Figures as of {fmtIst(s.asOf)}. Times in IST. Paper money.</p>
        </div>
        <Halts d={d} />
        <div className="grid" style={{ marginBottom: 16 }}>
          <Kpi label="Portfolio value" value={<span className="num">{fmtUsd(s.equity)}</span>} note={s.equity == null ? "no snapshot recorded yet" : `cash ${fmtUsd(s.cash)}`} />
          <Kpi label="Return vs $100,000" value={<Delta value={s.returnPct} unknownReason="no snapshot yet" />} />
          <Kpi label="Return vs SPY" value={<Delta value={s.vsSpyPct} unknownReason="SPY baseline not recorded yet" />} note={s.spyReturnPct == null ? "SPY: -" : `SPY ${fmtPct(s.spyReturnPct)}`} />
          <Kpi label="Cash" value={<span className="num">{s.cashPct == null ? "-" : `${s.cashPct.toFixed(1)}%`}</span>} note={`floor ${d.cfg.cash_reserve_pct}%`} />
          <Kpi label="Completed trades" value={<span className="num">{s.completed} of {s.required}</span>} note={`${s.openCount} open`} />
          <Kpi label="LLM cost today" value={<span className="num">{fmtUsd(d.spendToday)}</span>} note={`US date ${d.today}`} />
        </div>
        <div className="grid">
          <Card title="Equity curve vs SPY" id="curve" span="col-8" stale={stale} empty={s.curve.length < 2 ? "No data yet. The first equity snapshot is taken after the US open (20:30 IST)." : false}>
            <LineChart
              title="Portfolio return versus SPY return since the pilot baseline, in percent"
              series={[
                { name: "Portfolio", points: s.curve.map((p) => ({ x: p.t, y: p.portfolioPct, label: `${p.date} ${p.label}` })) },
                { name: "SPY", dashed: true, points: s.curve.map((p) => ({ x: p.t, y: p.spyPct })) },
              ]}
            />
            <Expand summary="Show the numbers as a table">
              <TableWrap caption="Equity snapshots">
                <thead><tr><th>Time</th><th>Label</th><th className="r">Equity</th><th className="r">Portfolio</th><th className="r">SPY</th></tr></thead>
                <tbody>
                  {s.curve.map((p) => (
                    <tr key={p.t + p.label}><td className="nowrap">{p.label === "baseline" ? `${p.date} close` : fmtIst(p.t)}</td><td>{p.label}</td><td className="r">{fmtUsd(p.equity)}</td><td className="r"><Delta value={p.portfolioPct} /></td><td className="r"><Delta value={p.spyPct} unknownReason="SPY price not recorded" /></td></tr>
                  ))}
                </tbody>
              </TableWrap>
            </Expand>
          </Card>
          <Card title="Positions" id="positions" span="col-4" empty={d.positions.rows.length ? false : "No open positions."} aside={<span className="xsmall muted">{d.positions.takenAt ? `as of ${fmtIst(d.positions.takenAt)}` : ""}</span>}>
            <TableWrap caption="Positions from the latest broker snapshot">
              <thead><tr><th>Ticker</th><th className="r">Qty</th><th className="r">Value</th><th className="r">% equity</th></tr></thead>
              <tbody>
                {d.positions.rows.map((p) => (
                  <tr key={p.ticker}><td className="mono">{p.ticker}</td><td className="r">{fmtNum(Number(p.qty))}</td><td className="r">{fmtUsd(Number(p.market_value))}</td><td className="r">{Number(p.pct_of_equity) > d.cfg.max_position_pct ? <span className="chip bad">{Number(p.pct_of_equity).toFixed(2)}% over cap</span> : `${Number(p.pct_of_equity).toFixed(2)}%`}</td></tr>
                ))}
              </tbody>
            </TableWrap>
          </Card>

          <TradeLedger d={d} />
          <Rejected d={d} />
          <Trust d={d} />
          <Costs d={d} />
          <Conditions d={d} />
          <Emails d={d} />
          <Health d={d} />
        </div>
      </main>
    </>
  );
}

function Halts({ d }: { d: KarthikData }) {
  if (!d.halts.length) return <div className="banner ok" role="status">No halt active. Kill switches: new entries stop if equity falls {d.cfg.daily_loss_halt_pct}% in a day or {d.cfg.drawdown_halt_pct}% from $100,000; model calls stop at {fmtUsd(d.cfg.daily_llm_kill_usd)} a day (exits still run). Orders are final: there is no undo, only halt or flatten.</div>;
  return (
    <div className="banner" role="alert">
      <b>Halt or flatten active.</b>
      <ul className="list">{d.halts.map((h) => <li key={h}>{h}</li>)}</ul>
    </div>
  );
}

function TradeLedger({ d }: { d: KarthikData }) {
  return (
    <Card title="Trade ledger" id="ledger" empty={d.trades.length ? false : "No trades yet. The first run is at 18:45 IST."} aside={<span className="xsmall muted">{d.trades.length} trades, newest first</span>}>
      <TableWrap caption="Every trade with its written reason, news, score, gate result, orders, fills and result">
        <thead>
          <tr><th>Time</th><th>Ticker</th><th>Side / status</th><th>Reason and news</th><th>Source</th><th className="r">Score</th><th className="r">Trust used</th><th>Gate</th><th>Orders and fills</th><th className="r">P&amp;L</th></tr>
        </thead>
        <tbody>
          {d.trades.map((t) => {
            const checks: { name: string; pass: boolean; detail: string }[] = t.gate_result?.checks ?? [];
            const passed = checks.filter((c) => c.pass).length;
            return (
              <tr key={t.id}>
                <td className="nowrap">{fmtIst(t.created_at)}<div className="xsmall muted">entry {t.entry_date}</div></td>
                <td className="mono">{t.ticker}</td>
                <td>buy, then sell<div className="xsmall">{STATUS_LABEL[t.status] ?? t.status}{t.dry_run ? " (dry run)" : ""}</div>{t.exit_reason ? <div className="xsmall muted">exit: {t.exit_reason}</div> : null}</td>
                <td style={{ minWidth: 260 }}>
                  <div className="small">{t.headline}</div>
                  <a className="xsmall" href={t.source_url} target="_blank" rel="noopener noreferrer">Open news item<span className="sr-only"> (opens in a new tab)</span></a>
                  <div className="xsmall muted">published {fmtIst(t.news_published_at)}</div>
                  <Expand summary="Full written reason"><div className="reason">{t.reason}</div></Expand>
                </td>
                <td className="xsmall">{t.source_id}</td>
                <td className="r">{Number(t.score).toFixed(3)}</td>
                <td className="r">{Number(t.trust_used).toFixed(2)}</td>
                <td>
                  <span className={`chip ${passed === checks.length && checks.length ? "good" : "bad"}`}>{passed}/{checks.length} passed</span>
                  <Expand summary="Checks">
                    <ul className="list xsmall">{checks.map((c) => <li key={c.name}>{c.pass ? "PASS" : "FAIL"} {c.name}: {c.detail}</li>)}</ul>
                  </Expand>
                </td>
                <td className="xsmall" style={{ minWidth: 220 }}>
                  {t.orders.length ? t.orders.map((o: any) => (
                    <div key={o.id}>{o.purpose} {o.side} {o.qty} {o.order_type}/{o.time_in_force}: <b>{o.status}</b>{o.status_reason ? ` (${String(o.status_reason).slice(0, 80)})` : ""}<div className="mono muted">{o.alpaca_order_id ?? "no broker id"} | {o.client_order_id}</div></div>
                  )) : <span className="muted">no orders</span>}
                  {t.fills.map((f: any) => <div key={f.id}>fill {f.side} {f.qty} at {fmtUsd(Number(f.price))} {fmtIst(f.filled_at)}</div>)}
                </td>
                <td className="r">{t.status === "closed" ? <><Delta value={Number(t.pnl_usd)} kind="usd" /><div className="xsmall"><Delta value={Number(t.return_pct)} /></div><div className="xsmall muted">vs SPY {fmtPct(t.excess_return_pct == null ? null : Number(t.excess_return_pct))}</div></> : <span className="muted xsmall">open or not filled</span>}</td>
              </tr>
            );
          })}
        </tbody>
      </TableWrap>
    </Card>
  );
}

function Rejected({ d }: { d: KarthikData }) {
  return (
    <Card title="Rejected candidates" id="rejected" empty={d.rejected.length ? false : d.candDate ? "No rejected candidates for the latest day." : "No candidates yet. The first decision run is at 18:45 IST."} aside={<span className="xsmall muted">{d.candDate ? `US date ${d.candDate}: ${d.candTotal} checked, ${d.candAccepted} passed every rule` : ""}</span>}>
      <TableWrap caption="Candidates that were not traded, with the recorded reason">
        <thead><tr><th>Ticker</th><th>Status</th><th>News</th><th className="r">Score</th><th>Reason not traded</th></tr></thead>
        <tbody>
          {d.rejected.map((c: any) => (
            <tr key={c.id}>
              <td className="mono">{c.ticker}</td>
              <td className="xsmall">{c.status === "unsure" ? <span className="chip warn">unsure, not acted on</span> : c.status === "error" ? <span className="chip bad">error</span> : c.status}</td>
              <td className="small" style={{ minWidth: 220 }}>{c.url ? <a href={c.url} target="_blank" rel="noopener noreferrer">{c.headline ?? "news item"}</a> : c.headline ?? "-"}</td>
              <td className="r">{c.score == null ? "-" : Number(c.score).toFixed(3)}</td>
              <td className="xsmall" style={{ minWidth: 260 }}>{c.reject_reason ?? "-"}</td>
            </tr>
          ))}
        </tbody>
      </TableWrap>
    </Card>
  );
}

function Trust({ d }: { d: KarthikData }) {
  const hist = d.trustHistory.filter((h: any) => h.entity_kind === "source");
  const lh = d.loopHealth;
  return (
    <Card title="Source trust and learning" id="trust" span="col-6" aside={lh ? <span className={`chip ${lh.status === "failing" ? "bad" : lh.status === "ok" ? "good" : ""}`}>loop {lh.status.replace("_", " ")}</span> : <span className="chip">loop not run yet</span>}>
      <p className="xsmall muted">trust = (prior x 6 + wins) / (6 + trades). A win beats SPY over the same holding period. Below 0.30 a source is ignored for entries. {lh?.detail ?? ""}</p>
      <TableWrap caption="Current trust per source">
        <thead><tr><th>Source</th><th className="r">Prior</th><th className="r">Trust</th><th className="r">Trades</th><th className="r">Wins</th><th>Last fetch</th></tr></thead>
        <tbody>
          {d.sources.map((s: any) => (
            <tr key={s.id}><td className="small">{s.name}</td><td className="r">{Number(s.prior_trust).toFixed(2)}</td><td className="r">{Number(s.trust).toFixed(3)}{Number(s.trust) < 0.3 ? <div className="chip warn">ignored</div> : null}</td><td className="r">{s.n}</td><td className="r">{s.wins}</td><td className="xsmall">{s.last_fetch_status ? <span className={`chip ${s.last_fetch_status === "ok" ? "" : "warn"}`}>{s.last_fetch_status}</span> : "-"} {fmtIst(s.last_fetch_at)}<div className="muted">{s.last_fetch_note ?? ""}</div></td></tr>
          ))}
        </tbody>
      </TableWrap>
      <h3 style={{ marginTop: 12 }}>Trust changes</h3>
      {hist.length ? (
        <TableWrap caption="Every trust change (text alternative to a chart)">
          <thead><tr><th>Time</th><th>Source</th><th className="r">Before</th><th className="r">After</th><th>Result vs SPY</th></tr></thead>
          <tbody>{hist.slice().reverse().map((h: any) => <tr key={h.id}><td className="nowrap xsmall">{fmtIst(h.created_at)}</td><td className="xsmall">{h.entity_id}</td><td className="r">{Number(h.before).toFixed(3)}</td><td className="r">{Number(h.after).toFixed(3)}</td><td><Delta value={Number(h.excess_return_pct)} /> {h.win ? "win" : "loss"}</td></tr>)}</tbody>
        </TableWrap>
      ) : <div className="state">No trust changes yet. Weights move after the first trade closes.</div>}
    </Card>
  );
}

function Costs({ d }: { d: KarthikData }) {
  const max = d.cfg.daily_llm_kill_usd * 1.1;
  const pctOf = (v: number) => `${Math.min(100, (v / max) * 100).toFixed(1)}%`;
  const level = d.spendToday >= d.cfg.daily_llm_kill_usd ? "bad" : d.spendToday >= d.cfg.daily_llm_alert_usd ? "warn" : "";
  return (
    <Card title="Daily running cost" id="cost" span="col-6">
      <p className="small">Today (US date {d.today}): <b className="num">{fmtUsd(d.spendToday)}</b> of model spend. {level === "bad" ? "Kill threshold reached: model calls are halted, exits still run." : level === "warn" ? "Alert threshold reached." : "Below the alert threshold."}</p>
      <div className="meter" role="meter" aria-valuemin={0} aria-valuemax={d.cfg.daily_llm_kill_usd} aria-valuenow={Number(d.spendToday.toFixed(4))} aria-label="Model spend today against the kill threshold">
        <div className={`meter-fill ${level}`} style={{ width: pctOf(d.spendToday) }} />
        <div className="meter-mark" style={{ left: pctOf(d.cfg.daily_llm_alert_usd) }}><span>alert {fmtUsd(d.cfg.daily_llm_alert_usd)}</span></div>
        <div className="meter-mark" style={{ left: pctOf(d.cfg.daily_llm_kill_usd) }}><span>kill {fmtUsd(d.cfg.daily_llm_kill_usd)}</span></div>
      </div>
      {d.costDays.length ? (
        <TableWrap caption="Model spend per day and model. Data feeds and hosting are on free tiers: $0.00.">
          <thead><tr><th>US date</th><th>Model</th><th className="r">Calls</th><th className="r">Tokens in</th><th className="r">Tokens out</th><th className="r">Cost</th></tr></thead>
          <tbody>
            {d.costDays.map((c) => <tr key={c.date + c.model}><td className="nowrap">{c.date}</td><td className="mono">{c.model}</td><td className="r">{fmtNum(c.calls)}</td><td className="r">{fmtNum(c.inTok)}</td><td className="r">{fmtNum(c.outTok)}</td><td className="r">{fmtUsd(c.cost)}</td></tr>)}
            <tr><td colSpan={5}>Data feeds (EDGAR, Alpaca, Finnhub, RSS) and hosting (Vercel, Neon, GitHub)</td><td className="r">{fmtUsd(0)}</td></tr>
          </tbody>
        </TableWrap>
      ) : <div className="state">No model calls recorded yet.</div>}
    </Card>
  );
}

function Conditions({ d }: { d: KarthikData }) {
  return (
    <Card title="Conditions history" id="config" span="col-6" empty={d.configs.length ? false : "No conditions recorded yet (defaults apply from the first job run)."}>
      <TableWrap caption="Every version of the pilot conditions">
        <thead><tr><th>Version</th><th>From</th><th>Source</th><th>Change</th></tr></thead>
        <tbody>
          {d.configs.map((c: any) => (
            <tr key={c.version}><td className="r">{c.version}</td><td className="nowrap xsmall">{fmtIst(c.effective_from)}</td><td className="xsmall">{c.source}{c.applied_by ? <div className="muted">{c.applied_by}</div> : null}</td><td className="xsmall" style={{ minWidth: 220 }}>{c.patch ? Object.entries(c.patch).map(([k, v]) => <div key={k}>{k}: {JSON.stringify(c.before?.[k])} to {JSON.stringify(v)}</div>) : c.note ?? "defaults"}</td></tr>
          ))}
        </tbody>
      </TableWrap>
      <p className="xsmall muted" style={{ marginTop: 8 }}>Current: max position {d.cfg.max_position_pct}%, cash reserve {d.cfg.cash_reserve_pct}%, max hold {d.cfg.max_hold_days} days, min score {d.cfg.min_score}, stop {d.cfg.stop_pct}%, take-profit {d.cfg.take_profit_pct}%, max {d.cfg.max_new_entries_per_day} new entries a day. Report format version {d.contracts[0]?.version ?? "-"}.</p>
    </Card>
  );
}

function Emails({ d }: { d: KarthikData }) {
  const mine = d.emails.filter((e) => e.verified);
  const other = d.emails.filter((e) => !e.verified);
  return (
    <Card title="Email log" id="emails" span="col-6">
      <h3>From Karthik (verified)</h3>
      {mine.length ? (
        <TableWrap caption="Verified emails and the recorded outcome">
          <thead><tr><th>Received</th><th>Subject</th><th>Outcome</th></tr></thead>
          <tbody>{mine.map((e) => <tr key={e.id}><td className="nowrap xsmall">{fmtIst(e.received_at)}</td><td className="small">{e.subject}</td><td className="xsmall" style={{ minWidth: 220 }}>{e.status === "applied" ? <span className="chip good">applied</span> : e.status === "unsure" ? <span className="chip warn">unsure, NOT applied</span> : <span className="chip bad">NOT applied</span>} {e.outcome}<div className="muted">ack {e.ack_sent ? "sent" : "not sent"}</div></td></tr>)}</tbody>
        </TableWrap>
      ) : <div className="state">No email from Karthik yet.</div>}
      <h3 style={{ marginTop: 12 }}>Other emails (ignored)</h3>
      {other.length ? (
        <TableWrap caption="Unverified emails: stored, never acted on, never replied to">
          <thead><tr><th>Received</th><th>From</th><th>Subject</th><th>Why ignored</th></tr></thead>
          <tbody>{other.map((e) => <tr key={e.id}><td className="nowrap xsmall">{fmtIst(e.received_at)}</td><td className="xsmall">{e.from_addr ?? "unknown"}</td><td className="small">{e.subject}</td><td className="xsmall">{e.verify_reason}</td></tr>)}</tbody>
        </TableWrap>
      ) : <div className="state">None.</div>}
      <h3 style={{ marginTop: 12 }}>Sent by the system</h3>
      {d.outbound.length ? (
        <TableWrap caption="Outgoing emails and the format validator result">
          <thead><tr><th>Time</th><th>Kind</th><th>Subject</th><th>Status</th></tr></thead>
          <tbody>{d.outbound.map((o) => <tr key={o.id}><td className="nowrap xsmall">{fmtIst(o.sent_at ?? o.created_at)}</td><td className="xsmall">{o.kind}</td><td className="small">{o.subject}</td><td className="xsmall"><span className={`chip ${o.status === "sent" ? "good" : o.status === "dry_run" ? "" : "bad"}`}>{o.status}</span>{o.fixed ? <div className="muted">validator fixed: {o.errors.join("; ")}</div> : null}{o.error ? <div>{o.error}</div> : null}</td></tr>)}</tbody>
        </TableWrap>
      ) : <div className="state">No emails sent yet. The first evening report is at 19:30 IST.</div>}
    </Card>
  );
}

function Health({ d }: { d: KarthikData }) {
  const b = d.breaches;
  return (
    <Card title="System health" id="health">
      <div className="jobs">
        {d.jobs.map((j) => (
          <div key={j.job} className="job">
            <b>{j.job}</b>
            <span className={`chip ${j.last_status === "failed" ? "bad" : j.stale ? "warn" : j.last_status === "ok" ? "good" : ""}`}>{j.last_status ?? "never run"}{j.stale && j.last_status ? ", stale" : ""}</span>
            <div className="muted">{fmtIst(j.last_run)}</div>
            {j.error ? <div className="loss">{j.error}</div> : null}
          </div>
        ))}
      </div>
      <p className="xsmall muted" style={{ marginTop: 8 }}>
        Reconciler {b?.at ? `checked ${fmtIst(b.at)}` : "not run yet"}: {b?.breaches?.length ? `${b.breaches.length} breach(es)` : "no breach"}
        {b?.warnings?.length ? `; warnings: ${b.warnings.join("; ")}` : ""}. Job freshness as JSON: <a href="/api/health">/api/health</a>.
      </p>
    </Card>
  );
}
