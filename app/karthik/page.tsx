import { loadKarthik, KarthikData } from "@/lib/dashboard/data";
import { Delta, fmtIst, fmtNum, fmtPct, fmtUsd } from "../components/format";
import { Bullet, Dumbbell, HBars, LineChart, StackedBars } from "../components/charts";
import { Sparkline, SplitBar } from "../components/spark";
import Link from "next/link";
import { COST_FAMILIES } from "@/lib/dashboard/data";
import { Card, Expand, Kpi, PageHead, TableWrap, loadFailed, staleText } from "../components/ui";

export const revalidate = 30; // public pages: at most one database read per 30 s per page, so crawlers or refresh loops cannot starve the jobs
export const metadata = { title: "Karthik - Anchorline Capital Pilot" };

/** Number or null: an unknown value stays unknown (Number(null) would show as 0). */
const num = (v: unknown): number | null => (v === null || v === undefined || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));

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
  if (!r.ok) return <main id="main"><PageHead title="Karthik: every trade and why" />{loadFailed(r)}</main>;
  const d = r.data;
  const s = d.summary;
  const stale = staleText(s.asOf);
  return (
    <>
      <main id="main">
        <PageHead eyebrow="Investment head" title="Karthik: every trade and why" sub={<>Conditions version {d.version ?? "-"}. Figures as of {fmtIst(s.asOf)}. Times in IST.</>} aside={<><Link className="chip" href="/committee">Committee</Link><Link className="chip" href="/admin/orders">Orders</Link><Link className="chip" href="/admin/runs">Job runs</Link><Link className="chip" href="/admin/roi">Cost and ROI</Link><Link className="chip" href="/admin/logs">Logs</Link></>} />
        <Halts d={d} />
        <div className="grid" style={{ marginBottom: 16 }}>
          <Kpi label="Portfolio value" value={<span className="num">{fmtUsd(s.equity)}</span>} note={<>{s.equity == null ? "first snapshot after the US open" : `cash ${fmtUsd(s.cash)}`}<Sparkline values={s.curve.map((p) => p.equity)} /></>} />
          <Kpi label="Return vs SPY" value={<Delta value={s.vsSpyPct} unknownReason="after the first close" />} note={<>{`you ${fmtPct(s.returnPct)} · SPY ${fmtPct(s.spyReturnPct)}`}<Sparkline values={s.curve.map((p) => (p.spyPct == null ? null : p.portfolioPct - p.spyPct))} slot={2} /></>} />
          <Kpi label="Trades completed" value={<span className="num">{s.completed}<span className="muted small"> / {s.required}</span></span>} note={<><div className="scorebar" style={{ marginTop: 6 }} aria-hidden="true"><span style={{ width: `${Math.min(100, (s.completed / Math.max(1, s.required)) * 100)}%` }} /></div>{s.openCount} open{s.winRate != null ? ` · ${s.winRate.toFixed(0)}% beat SPY` : ""}</>} />
          <Kpi label="Cash" value={<span className="num">{s.cashPct == null ? "-" : `${s.cashPct.toFixed(1)}%`}</span>} note={`floor ${d.cfg.cash_reserve_pct}% · cap ${d.cfg.max_position_pct}% a stock`} />
          <Kpi label="Model cost today" value={<span className="num">{fmtUsd(d.spendToday)}</span>} note={<>{`kill at ${fmtUsd(d.cfg.daily_llm_kill_usd)}`}<Sparkline values={d.costSeries.map((c) => Object.entries(c).filter(([k]) => k !== "date").reduce((a, [, v]) => a + Number(v), 0))} slot={3} /></>} />
          <Kpi label="Today's ideas" value={<span className="num">{d.candAccepted}<span className="muted small"> of {fmtNum(d.candTotal)}</span></span>} note={d.candDate ? `passed every rule, US ${d.candDate}` : "first run 18:43 IST"} />
        </div>
        <div className="grid">
          <Card title="Portfolio vs SPY" id="curve" span="col-8" stale={stale} empty={s.curve.length < 2 ? "No line yet: the first equity snapshot is taken after the US open (about 20:33 IST). Until then the start value is $100,000." : false}>
            <p className="card-sub">Return since the $100,000 start, in percent. SPY is the S&amp;P 500 fund over the same time.</p>
            <LineChart title="Portfolio return versus SPY return since the pilot baseline, in percent" series={[
              { name: "Portfolio", slot: 1, points: s.curve.map((p) => ({ x: p.t, y: p.portfolioPct, note: fmtUsd(p.equity) })) },
              { name: "SPY", slot: 2, dashed: true, points: s.curve.map((p) => ({ x: p.t, y: p.spyPct })) },
            ]} />
            <Expand summary="Show the numbers as a table">
              <TableWrap caption="Equity snapshots">
                <thead><tr><th>Time</th><th>Label</th><th className="r">Equity</th><th className="r">Portfolio</th><th className="r">SPY</th></tr></thead>
                <tbody>{s.curve.map((p) => <tr key={p.t + p.label}><td className="nowrap">{p.label === "baseline" ? `${p.date} close` : fmtIst(p.t)}</td><td>{p.label}</td><td className="r">{fmtUsd(p.equity)}</td><td className="r"><Delta value={p.portfolioPct} /></td><td className="r"><Delta value={p.spyPct} unknownReason="SPY price not recorded" /></td></tr>)}</tbody>
              </TableWrap>
            </Expand>
          </Card>
          <Card title="Today's pipeline" id="funnel" span="col-4" empty={d.funnel.length ? false : "No decision run yet. The first one is at 18:43 IST."} aside={d.candDate ? <span className="xsmall muted">US {d.candDate}</span> : null}>
            <p className="card-sub">From every news item read to the orders that filled. Each step is a rule in code.</p>
            <HBars title="Pipeline funnel for the latest trading day" rows={d.funnel.map((f) => ({ label: f.stage, value: f.value }))} />
          </Card>

          <TradeCards d={d} />

          <div className="col-12 cols-2">
            <div className="stack">
          <Card title="Why ideas were not traded" id="reasons" span="col-6" empty={d.reasons.length ? false : "Nothing rejected yet."} aside={d.candDate ? <span className="xsmall muted">US {d.candDate}</span> : null}>
            <p className="card-sub">Every rejected idea has one recorded reason. Hover a bar for the count.</p>
            <HBars title="Rejected candidates by reason" rows={d.reasons.slice(0, 10).map((r) => ({ label: r.label, value: r.count }))} />
            <Rejected d={d} />
          </Card>
              <Trust d={d} />
              <Emails d={d} />
            </div>
            <div className="stack">
              <SourceResults d={d} />
              <Costs d={d} />
              <Positions d={d} />
              <Conditions d={d} />
            </div>
          </div>
          <Health d={d} />
        </div>
      </main>
    </>
  );
}

function SourceResults({ d }: { d: KarthikData }) {
  return (
    <Card title="Results by news source" id="sources" span="col-6" aside={<Link className="xsmall" href="/admin/sources">Sources and learning</Link>}>
      <TableWrap caption="Trades, completed trades, win rate against SPY, average return and trust for each source">
        <thead><tr><th>Source</th><th className="r">Trades</th><th className="r">Completed</th><th className="r">Beat SPY</th><th className="r">Avg return</th><th className="r">Trust start to now</th></tr></thead>
        <tbody>
          {d.sourceResults.map((x) => (
            <tr key={x.id}>
              <td className="small">{x.name}<div className="mono muted">{x.id}</div>{x.blocked ? <span className="chip bad">blocked by you</span> : null}{x.fetch && x.fetch !== "ok" ? <span className="chip warn">feed {x.fetch}</span> : null}</td>
              <td className="r">{x.trades}{x.notFilled ? <div className="xsmall muted">{x.notFilled} not filled</div> : null}</td>
              <td className="r">{x.completed}</td>
              <td className="r">{x.winRate == null ? <span className="muted" title="no completed trade yet">-</span> : `${x.winRate.toFixed(0)}%`}</td>
              <td className="r"><Delta value={x.avgReturn} unknownReason="no completed trade yet" /></td>
              <td className="r">{x.prior.toFixed(2)} to {x.trust.toFixed(3)}</td>
            </tr>
          ))}
        </tbody>
      </TableWrap>
      <p className="xsmall muted" style={{ marginTop: 8 }}>To stop buying from a source, email the pilot mailbox, for example: &quot;Block finnhub as a source.&quot; It becomes the <span className="mono">source_blocklist</span> condition, is confirmed by reply, and shows in Conditions history. A dash means no completed trade from that source yet.</p>
    </Card>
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

function Positions({ d }: { d: KarthikData }) {
  const invested = d.positions.rows.reduce((a: number, p: any) => a + Number(p.market_value || 0), 0);
  return (
    <Card title="Holdings" id="positions" span="col-6" aside={<span className="xsmall muted">{d.positions.takenAt ? `as of ${fmtIst(d.positions.takenAt)}` : ""}</span>}>
      <SplitBar parts={[{ label: "Invested", value: invested, slot: 1 }, { label: "Cash", value: d.summary.cash ?? (invested ? 0 : 100_000), slot: 3 }]} />
      {d.positions.rows.length ? (
        <>
          <HBars title="Position size as percent of the portfolio" max={Math.max(d.cfg.max_position_pct, ...d.positions.rows.map((p: any) => Number(p.pct_of_equity)))} valueLabel={(v) => `${v.toFixed(2)}%`} rows={d.positions.rows.map((p: any) => ({ label: p.ticker, value: Number(p.pct_of_equity), note: `${fmtNum(Number(p.qty))} shares, ${fmtUsd(Number(p.market_value))}${Number(p.pct_of_equity) > d.cfg.max_position_pct ? " - OVER CAP" : ""}` }))} />
          <p className="xsmall muted" style={{ marginTop: 6 }}>Cap {d.cfg.max_position_pct}% per stock. Bars are scaled to the cap.</p>
        </>
      ) : <div className="state">No open positions.</div>}
    </Card>
  );
}

function TradeCards({ d }: { d: KarthikData }) {
  const shown = d.trades.slice(0, 12);
  return (
    <Card title="Trades and their reasons" id="trades" empty={d.trades.length ? false : "No trades yet. The first decision run is at 18:43 IST; buys fill at the 20:00 IST open."} aside={<span className="xsmall muted">{d.trades.length} trades, newest first</span>}>
      <div className="tradecards">
        {shown.map((t) => {
          const checks: { pass: boolean }[] = t.gate_result?.checks ?? [];
          const passed = checks.filter((c) => c.pass).length;
          const closed = t.status === "closed";
          const minUsed = num(t.gate_result?.min_score) ?? d.cfg.min_score;
          return (
            <article key={t.id} className="tcard" aria-label={`${t.ticker} trade`}>
              <div className="tcard-top">
                <span className="tcard-ticker mono" style={{ fontSize: "var(--fs-20)" }}>{t.ticker}</span>
                <span className={`chip ${closed ? ((num(t.excess_return_pct) ?? 0) > 0 ? "good" : num(t.excess_return_pct) == null ? "" : "bad") : t.status === "not_filled" || t.status === "rejected" ? "bad" : ""}`}>{STATUS_LABEL[t.status] ?? t.status}{t.dry_run ? " (dry run)" : ""}</span>
              </div>
              <div className="tcard-head">{t.headline}</div>
              <div className="tcard-meta"><span>{t.source_id}</span><span>·</span><span>news {fmtIst(t.news_published_at)}</span><span>·</span><a href={t.source_url} target="_blank" rel="noopener noreferrer">source<span className="sr-only"> (opens in a new tab)</span></a></div>
              <div className="xsmall muted">Score {Number(t.score).toFixed(3)} (line = minimum {minUsed} when decided)</div>
              <div className="scorebar" aria-hidden="true"><span style={{ width: `${Math.min(100, Number(t.score) * 100)}%` }} /><i style={{ left: `${minUsed * 100}%` }} /></div>
              <div className="tcard-meta"><span>{passed}/{checks.length} rules passed</span><span>·</span><span>{t.target_qty ?? t.qty} shares planned</span><span>·</span><span>sell by {t.planned_exit_date ?? "-"}</span></div>
              {closed ? <div className="small">Result <Delta value={num(t.pnl_usd)} kind="usd" unknownReason="not recorded" /> (<Delta value={num(t.return_pct)} unknownReason="not recorded" />), vs SPY {fmtPct(num(t.excess_return_pct))}{t.exit_reason ? `, exit: ${t.exit_reason}` : ""}</div> : null}
              <Expand summary="Full written reason"><div className="reason">{t.reason}</div></Expand>
            </article>
          );
        })}
      </div>
      <Expand summary="Full trade ledger: every order, fill and rule check"><TradeLedger d={d} /></Expand>
    </Card>
  );
}

function TradeLedger({ d }: { d: KarthikData }) {
  return (
    <>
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
                <td className="r">{num(t.trust_used)?.toFixed(2) ?? "-"}</td>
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
                <td className="r">{t.status === "closed" ? <><Delta value={num(t.pnl_usd)} kind="usd" unknownReason="not recorded" /><div className="xsmall"><Delta value={num(t.return_pct)} unknownReason="not recorded" /></div><div className="xsmall muted">vs SPY {fmtPct(num(t.excess_return_pct))}</div></> : <span className="muted xsmall">{STATUS_LABEL[t.status] ?? t.status}</span>}</td>
              </tr>
            );
          })}
        </tbody>
      </TableWrap>
    </>
  );
}

function Rejected({ d }: { d: KarthikData }) {
  return (
    <Expand summary={`Show the ${d.rejected.length} highest-scoring rejected ideas with their news`}>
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
    </Expand>
  );
}

function Trust({ d }: { d: KarthikData }) {
  const hist = d.trustHistory.filter((h: any) => h.entity_kind === "source");
  const lh = d.loopHealth;
  return (
    <Card title="Source trust and learning" id="trust" span="col-6" aside={lh ? <span className={`chip ${lh.status === "failing" ? "bad" : lh.status === "ok" ? "good" : ""}`}>loop {lh.status.replace("_", " ")}</span> : <span className="chip">loop not run yet</span>}>
      <p className="xsmall muted">trust = (prior x 6 + wins) / (6 + trades). A win beats SPY over the same holding period. Below 0.30 a source is ignored for entries. {lh?.detail ?? ""}</p>
      <Dumbbell title="Source trust: starting value to current value" floor={0.3} rows={d.sources.map((x: any) => ({ label: x.name, from: Number(x.prior_trust), to: Number(x.trust), note: `${x.n} trades, ${x.wins} wins` }))} />
      <Expand summary="Show trust and feed status as a table">
      <TableWrap caption="Current trust per source">
        <thead><tr><th>Source</th><th className="r">Prior</th><th className="r">Trust</th><th className="r">Trades</th><th className="r">Wins</th><th>Last fetch</th></tr></thead>
        <tbody>
          {d.sources.map((s: any) => (
            <tr key={s.id}><td className="small">{s.name}</td><td className="r">{Number(s.prior_trust).toFixed(2)}</td><td className="r">{Number(s.trust).toFixed(3)}{Number(s.trust) < 0.3 ? <div className="chip warn">ignored</div> : null}</td><td className="r">{s.n}</td><td className="r">{s.wins}</td><td className="xsmall">{s.last_fetch_status ? <span className={`chip ${s.last_fetch_status === "ok" ? "" : "warn"}`}>{s.last_fetch_status}</span> : "-"} {fmtIst(s.last_fetch_at)}<div className="muted">{s.last_fetch_note ?? ""}</div></td></tr>
          ))}
        </tbody>
      </TableWrap>
      </Expand>
      <h3 style={{ marginTop: 12 }}>Trust changes</h3>
      {hist.length ? (
        <TableWrap caption="Every trust change (text alternative to a chart)">
          <thead><tr><th>Time</th><th>Source</th><th className="r">Before</th><th className="r">After</th><th>Result vs SPY</th></tr></thead>
          <tbody>{hist.slice().reverse().map((h: any) => <tr key={h.id}><td className="nowrap xsmall">{fmtIst(h.created_at)}</td><td className="xsmall">{h.entity_id}</td><td className="r">{Number(h.before).toFixed(3)}</td><td className="r">{Number(h.after).toFixed(3)}</td><td><Delta value={num(h.excess_return_pct)} unknownReason="not recorded" /> {h.win == null ? "" : h.win ? "win" : "loss"}</td></tr>)}</tbody>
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
      <Bullet value={d.spendToday} alert={d.cfg.daily_llm_alert_usd} kill={d.cfg.daily_llm_kill_usd} label="Model spend today against the alert and kill limits" />
      <div className="stat-row">
        <div className="stat"><div className="k">Total so far</div><div className="v">{fmtUsd(d.costStats.totalCost)}</div></div>
        <div className="stat"><div className="k">Model calls</div><div className="v">{fmtNum(d.costStats.totalCalls)}</div></div>
        <div className="stat"><div className="k">Per call</div><div className="v">{d.costStats.costPerCall == null ? "-" : `$${d.costStats.costPerCall.toFixed(4)}`}</div></div>
        <div className="stat"><div className="k">Per trade placed</div><div className="v">{d.costStats.costPerTrade == null ? "-" : fmtUsd(d.costStats.costPerTrade)}</div></div>
      </div>
      {d.costSeries.length ? (
        <div style={{ marginTop: 12 }}>
          <StackedBars title="Model spend per US day by model family" rows={d.costSeries} keys={([{ key: COST_FAMILIES[0], slot: 1 }, { key: COST_FAMILIES[1], slot: 2 }, { key: COST_FAMILIES[2], slot: 3 }] as { key: string; slot: 1 | 2 | 3 }[]).filter((k) => d.costSeries.some((r) => Number((r as any)[k.key] ?? 0) > 0))} refLines={[{ value: d.cfg.daily_llm_alert_usd, label: "alert" }]} />
        </div>
      ) : null}
      <Expand summary="Show spend per day and model as a table">
      {d.costDays.length ? (
        <TableWrap caption="Model spend per day and model. Data feeds and hosting are on free tiers: $0.00.">
          <thead><tr><th>US date</th><th>Model</th><th className="r">Calls</th><th className="r">Tokens in</th><th className="r">Tokens out</th><th className="r">Cost</th></tr></thead>
          <tbody>
            {d.costDays.map((c) => <tr key={c.date + c.model}><td className="nowrap">{c.date}</td><td className="mono">{c.model}</td><td className="r">{fmtNum(c.calls)}</td><td className="r">{fmtNum(c.inTok)}</td><td className="r">{fmtNum(c.outTok)}</td><td className="r">{fmtUsd(c.cost)}</td></tr>)}
            <tr><td colSpan={5}>Data feeds (EDGAR, Alpaca, Finnhub, RSS) and hosting (Vercel, Neon, GitHub)</td><td className="r">{fmtUsd(0)}</td></tr>
          </tbody>
        </TableWrap>
      ) : <div className="state">No model calls recorded yet.</div>}
      </Expand>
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
          <tbody>{other.map((e) => <tr key={e.id}><td className="nowrap xsmall">{fmtIst(e.received_at)}</td><td className="xsmall">{e.from_addr ?? "unknown"}</td><td className="xsmall muted">hidden</td><td className="xsmall">{e.verify_reason}</td></tr>)}</tbody>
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
      {d.jobDays.length ? (
        <div className="jobgrid" style={{ ["--days" as any]: d.jobDays.length, marginBottom: 12 }} role="table" aria-label="Job runs per day, UTC dates">
          <div className="row" role="row"><span role="columnheader">Job</span>{d.jobDays.map((day) => <span key={day} role="columnheader" className="muted">{day.slice(5)}</span>)}</div>
          {d.jobGrid.map((r) => (
            <div key={r.job} className="row" role="row">
              <span role="rowheader" className="mono">{r.job}</span>
              {r.days.map((c) => <span key={c.day} role="cell" className={`cell ${c.status}`} title={`${r.job} on ${c.day}: ${c.status}, ${c.runs} run(s)`}>{c.status === "ok" ? "✓ ok" : c.status === "failed" ? "✕ fail" : c.status === "none" ? "-" : `! ${c.status}`}</span>)}
            </div>
          ))}
        </div>
      ) : null}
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
        {b?.warnings?.length ? `; warnings: ${b.warnings.join("; ")}` : ""}. Job freshness as JSON: <a href="/api/health">/api/health</a>. Each day and each missed run: <Link href="/admin/runs">Job runs</Link>.
      </p>
    </Card>
  );
}
