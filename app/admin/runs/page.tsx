import { loadRuns, etClock, type CellStatus } from "@/lib/dashboard/ops";
import { fmtIst } from "../../components/format";
import { Card, Expand, PageHead, TableWrap, loadFailed } from "../../components/ui";

export const revalidate = 30; // public pages: at most one database read per 30 s per page
export const metadata = { title: "Job runs - Anchorline Capital Pilot" };

const TITLE = "Job runs";
const LABEL: Record<CellStatus, string> = { ok: "✓ ran", skipped: "✓ already done", failed: "✕ FAILED", partial: "! partial", running: "! running", missed: "✕ MISSED", pending: "· pending", due: "! due now", not_live: "- not run", weekend: "-" };
const dur = (s: number | null) => (s == null ? "-" : s < 60 ? `${s.toFixed(1)} s` : `${(s / 60).toFixed(1)} min`);
const dayLabel = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });

export default async function RunsPage() {
  const r = await loadRuns();
  if (!r.ok) return <main id="main"><PageHead eyebrow="Admin" title={TITLE} />{loadFailed(r)}</main>;
  const d = r.data;
  return (
    <main id="main">
      <PageHead eyebrow="Admin" title={TITLE} sub={<>What each scheduled job does, whether it ran on each pilot day, and what to do when it did not. Checked {fmtIst(d.now)}. {d.liveFrom ? `The pilot system went live on ${Number(d.liveFrom.slice(8))} Dec.` : "No job has run yet."}</>} />
      <div className="grid">
        <Card title="Plain-language feedback" span="col-5">
          <ul className="feedback">
            {d.feedback.map((f, i) => (
              <li key={i} className={f.level}>
                <span className="fi" aria-hidden="true">{f.level === "ok" ? "✓" : f.level === "bad" ? "✕" : f.level === "warn" ? "!" : "i"}</span>
                <span>{f.text}{f.todo ? <div className="xsmall muted">What to do: {f.todo}</div> : null}</span>
              </li>
            ))}
          </ul>
        </Card>
        <Card title="Expected schedule" span="col-7">
          <TableWrap caption="Each job, its time window in IST and ET, and what it does">
            <thead><tr><th>Job</th><th>IST</th><th>ET</th><th>What it does</th></tr></thead>
            <tbody>
              {d.schedule.map((s) => (
                <tr key={s.job}><td className="mono nowrap">{s.job}</td><td className="xsmall">{s.ist}</td><td className="xsmall">{s.et}</td><td className="small">{s.what}<div className="xsmall muted">{s.trigger}</div></td></tr>
              ))}
            </tbody>
          </TableWrap>
        </Card>
        <Card title="Each pilot day: did every job run?" span="col-12" aside={<span className="xsmall muted">US trading days, {d.days.length} in the window</span>}>
          <div className="table-wrap" role="region" aria-label="Job runs per pilot day" tabIndex={0}>
            <table className="runs-grid">
              <caption>Status of each expected job on each US trading day. MISSED: window passed with no run. Pending: window still ahead.</caption>
              <thead><tr><th>Job</th>{d.days.map((x) => <th key={x}>{dayLabel(x)}</th>)}</tr></thead>
              <tbody>
                {d.grid.map((row, i) => (
                  <tr key={d.schedule[i].job}>
                    <th scope="row" className="mono" style={{ paddingRight: 8 }}>{d.schedule[i].job}</th>
                    {row.map((c) => (
                      <td key={c.day}>
                        <div className={`cell ${c.status}`} title={c.note ?? c.numbers}>
                          <b>{LABEL[c.status]}{c.runs > 1 ? ` (${c.runs} runs)` : ""}</b>
                          {c.started ? <span>{etClock(c.started)}{c.durationS != null ? ` · ${dur(c.durationS)}` : ""}</span> : <span>{c.note ?? ""}</span>}
                          {c.error ? <span className="loss">{c.error}</span> : c.started ? <span className="xsmall" style={{ overflowWrap: "anywhere" }}>{c.numbers.length > 90 ? `${c.numbers.slice(0, 90)}…` : c.numbers}</span> : null}
                        </div>
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
        <Card title="Full run history" span="col-12" empty={d.history.length ? false : "No job has run yet."} aside={<span className="xsmall muted">{d.totalRuns} runs, newest first</span>}>
          <Expand summary={`Show all ${d.history.length} runs`}>
            <TableWrap caption="Every job run with its status, timing and key numbers">
              <thead><tr><th>Job</th><th>Run key</th><th>Status</th><th>Started</th><th>Finished</th><th className="r">Took</th><th>Key numbers</th><th>Error</th></tr></thead>
              <tbody>
                {d.history.map((h) => (
                  <tr key={h.id}>
                    <td className="mono nowrap">{h.job}</td>
                    <td className="mono xsmall">{h.runKey}</td>
                    <td><span className={`chip ${h.status === "ok" ? "good" : h.status === "failed" ? "bad" : h.status === "skipped" ? "" : "warn"}`}>{h.status}</span></td>
                    <td className="nowrap xsmall">{fmtIst(h.started)}<div className="muted">{etClock(h.started)}</div></td>
                    <td className="nowrap xsmall">{fmtIst(h.finished)}</td>
                    <td className="r">{dur(h.durationS)}</td>
                    <td className="xsmall" style={{ minWidth: 240 }}>{h.numbers}</td>
                    <td className="xsmall loss">{h.error ?? ""}</td>
                  </tr>
                ))}
              </tbody>
            </TableWrap>
          </Expand>
        </Card>
      </div>
    </main>
  );
}
