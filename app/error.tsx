"use client";

/**
 * Shown when a page cannot read the pilot database and has never rendered before. Once a page has rendered,
 * a failed refresh keeps serving the last good page instead (pages throw on a failed read).
 */
export default function ErrorPage({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  const at = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date());
  return (
    <main id="main">
      <div className="page-head"><div><h1>Figures could not be loaded</h1><p className="muted small">Checked {at} IST.</p></div></div>
      <div className="state error" role="alert">
        The pilot database could not be read just now, so no figures are shown rather than guessed. The pipeline itself keeps running; this page only reads.{error.digest ? ` Reference ${error.digest}.` : ""}
      </div>
      <p style={{ marginTop: 12 }}>
        <button type="button" className="theme-toggle" onClick={() => reset()}>Try again</button>
      </p>
    </main>
  );
}
