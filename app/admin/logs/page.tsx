import Link from "next/link";
import { loadLogs, LOG_LEVELS } from "@/lib/dashboard/ops";
import { JOB_NAMES } from "@/lib/dashboard/data";
import { fmtIst } from "../../components/format";
import { Card, PageHead, TableWrap, loadFailed } from "../../components/ui";

export const dynamic = "force-dynamic"; // filters come from the query string
export const metadata = { title: "Logs - Anchorline Capital Pilot" };

const TITLE = "Logs";

function href(level: string | null, job: string | null) {
  const q = new URLSearchParams();
  if (level) q.set("level", level);
  if (job) q.set("job", job);
  const s = q.toString();
  return `/admin/logs${s ? `?${s}` : ""}`;
}

export default async function LogsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const sp = await searchParams;
  const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
  const r = await loadLogs({ level: one(sp.level), job: one(sp.job) });
  if (!r.ok) return <main id="main"><PageHead eyebrow="Admin" title={TITLE} />{loadFailed(r)}</main>;
  const d = r.data;
  const count = (list: { key: string; count: number }[], k: string) => list.find((x) => x.key === k)?.count ?? 0;
  return (
    <main id="main">
      <PageHead eyebrow="Admin" title={TITLE} sub="Every step the jobs logged, newest first (last 300 shown). This page is public: email addresses are masked, other people's email subjects are hidden, and no raw data or secret is ever shown." />
      <Card title="Filter" span="col-12">
        <div className="filters" role="group" aria-label="Filter by level">
          <span className="xsmall muted" style={{ minWidth: 44 }}>Level</span>
          <Link className="chip" aria-current={d.level == null ? "true" : undefined} href={href(null, d.job)}>all ({d.total})</Link>
          {LOG_LEVELS.map((l) => <Link key={l} className="chip" aria-current={d.level === l ? "true" : undefined} href={href(l, d.job)}>{l} ({count(d.byLevel, l)})</Link>)}
        </div>
        <div className="filters" role="group" aria-label="Filter by job">
          <span className="xsmall muted" style={{ minWidth: 44 }}>Job</span>
          <Link className="chip" aria-current={d.job == null ? "true" : undefined} href={href(d.level, null)}>all</Link>
          {JOB_NAMES.map((j) => <Link key={j} className="chip" aria-current={d.job === j ? "true" : undefined} href={href(d.level, j)}>{j} ({count(d.byJob, j)})</Link>)}
        </div>
      </Card>
      <div style={{ height: 16 }} />
      <Card title={`Events${d.level || d.job ? `: ${[d.level, d.job].filter(Boolean).join(", ")}` : ""}`} empty={d.rows.length ? false : d.level || d.job ? "No events match this filter. Choose \"all\" to see every event." : "No events logged yet. The first job of the day is the mail poll at 17:30 IST."} aside={<span className="xsmall muted">{d.rows.length} shown</span>}>
        <TableWrap caption="Logged job steps with input and output">
          <thead><tr><th>Time (IST)</th><th>Job</th><th>Step</th><th>Level</th><th>Input</th><th>Output</th></tr></thead>
          <tbody>
            {d.rows.map((e) => (
              <tr key={e.id}>
                <td className="nowrap xsmall">{fmtIst(e.at)}</td>
                <td className="mono nowrap">{e.job ?? "-"}</td>
                <td className="mono xsmall">{e.step}</td>
                <td><span className={`lvl ${e.level}`}>{e.level}</span></td>
                <td className="xsmall" style={{ minWidth: 200, maxWidth: 360, overflowWrap: "anywhere" }}>{e.input ?? <span className="muted">-</span>}</td>
                <td className="xsmall" style={{ minWidth: 240, maxWidth: 440, overflowWrap: "anywhere" }}>{e.output == null ? <span className="muted">-</span> : e.output.length > 180 ? <>{e.output.slice(0, 160)}…<details><summary className="xsmall">Show all</summary><div className="mono" style={{ overflowWrap: "anywhere" }}>{e.output}</div></details></> : e.output}{e.reasoning ? <div className="muted">why: {e.reasoning}</div> : null}</td>
              </tr>
            ))}
          </tbody>
        </TableWrap>
      </Card>
    </main>
  );
}
