"use client";

export default function ErrorPage({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  const at = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date());
  return (
    <main id="main" style={{ maxWidth: 1200, margin: "0 auto", padding: 16 }}>
      <h1>Could not load</h1>
      <div className="state error" role="alert">
        Could not load this page at {at} IST. No figures are shown rather than guessed. {error.digest ? `Reference ${error.digest}.` : ""}
      </div>
      <p style={{ marginTop: 12 }}>
        <button type="button" className="theme-toggle" onClick={() => reset()}>Try again</button>
      </p>
    </main>
  );
}
