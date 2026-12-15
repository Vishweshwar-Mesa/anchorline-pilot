import type { ReactNode } from "react";
import { fmtIst } from "./format";

/** Page title block: one H1, a plain sub-line, optional chips on the right. */
export function PageHead({ title, sub, eyebrow, aside }: { title: string; sub?: ReactNode; eyebrow?: string; aside?: ReactNode }) {
  return (
    <div className="page-head">
      <div>
        {eyebrow ? <span className="eyebrow">{eyebrow}</span> : null}
        <h1>{title}</h1>
        {sub ? <p className="muted small">{sub}</p> : null}
      </div>
      {aside ? <div className="page-head-aside">{aside}</div> : null}
    </div>
  );
}

/**
 * On a failed database read: during the build, render the error state (the page revalidates in 30 s);
 * at run time, throw, so incremental regeneration keeps serving the last good page. A page that has never
 * rendered falls through to app/error.tsx, which shows a friendly error state.
 */
export function loadFailed(r: { error: string; loadedAt: string }): ReactNode {
  if (process.env.NEXT_PHASE === "phase-production-build") return <LoadError error={r.error} loadedAt={r.loadedAt} />;
  throw new Error(`Could not load: ${r.error}`);
}

/** Progress toward the required completed trades (completed = bought and sold, sell filled), with days left. */
export function Progress({ completed, required, daysLeft, open, pilotEnd = "2026-12-18", compact }: { completed: number; required: number; daysLeft: number; open?: number; pilotEnd?: string; compact?: boolean }) {
  const pct = Math.min(100, (completed / Math.max(1, required)) * 100);
  const end = new Date(`${pilotEnd}T12:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
  return (
    <div className={`progress${compact ? " compact" : ""}`}>
      <div className="progress-top">
        <span className="kpi-label">Completed trades</span>
        <span className="xsmall muted">{daysLeft} trading day{daysLeft === 1 ? "" : "s"} left to {end}</span>
      </div>
      <div className="progress-num"><span className="num">{completed}</span><span className="muted"> / {required}</span></div>
      <div className="progress-bar" role="progressbar" aria-valuemin={0} aria-valuemax={required} aria-valuenow={completed} aria-label={`Completed trades ${completed} of ${required}`}>
        <span style={{ width: `${pct}%` }} />
      </div>
      <div className="xsmall muted">Completed means bought and sold, with the sell filled.{open != null ? ` ${open} open now.` : ""} A trade without a good reason is never made to reach the number.</div>
    </div>
  );
}

/** Card with designed states. Pass exactly one of: children, empty, error. */
export function Card({ title, id, span = "col-12", children, empty, error, stale, aside }: { title: string; id?: string; span?: string; children?: ReactNode; empty?: string | false; error?: string | null; stale?: string | null; aside?: ReactNode }) {
  return (
    <section className={`card ${span}`} aria-labelledby={id ? `${id}-h` : undefined} id={id}>
      <div className="card-head">
        <h2 id={id ? `${id}-h` : undefined}>{title}</h2>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
          {stale ? <StaleChip text={stale} /> : null}
          {aside}
        </div>
      </div>
      {error ? <div className="state error" role="alert">{error}</div> : empty ? <div className="state">{empty}</div> : children}
    </section>
  );
}

export function StaleChip({ text }: { text: string }) {
  return <span className="chip warn" title={text}>Stale: {text}</span>;
}

export function Kpi({ label, value, note, big, span = "col-2" }: { label: string; value: ReactNode; note?: ReactNode; big?: boolean; span?: string }) {
  return (
    <div className={`kpi ${span}`}>
      <div className="kpi-label">{label}</div>
      <div className={`kpi-value${big ? " big" : ""}`}>{value}</div>
      {note ? <div className="kpi-note">{note}</div> : null}
    </div>
  );
}

export function TableWrap({ caption, children }: { caption: string; children: ReactNode }) {
  return (
    <div className="table-wrap" role="region" aria-label={caption} tabIndex={0}>
      <table>
        <caption>{caption}</caption>
        {children}
      </table>
    </div>
  );
}

export function Expand({ summary, children }: { summary: string; children: ReactNode }) {
  return (
    <details>
      <summary>{summary}</summary>
      {children}
    </details>
  );
}

export function LoadError({ error, loadedAt }: { error: string; loadedAt: string }) {
  return (
    <div className="state error" role="alert">
      Could not load: {error}. Checked {fmtIst(loadedAt)}. No figures are shown because none could be read from the database.
    </div>
  );
}

/** "stale" if older than 36 hours. */
export function staleText(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const h = (Date.now() - new Date(iso).getTime()) / 3_600_000;
  return h > 36 ? `data is ${Math.round(h)} hours old` : null;
}
