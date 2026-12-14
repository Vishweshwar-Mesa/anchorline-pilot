export default function Loading() {
  return (
    <main id="main" style={{ maxWidth: 1200, margin: "0 auto", padding: 16 }}>
      <div className="state" role="status" aria-live="polite">Loading figures from the pilot database...</div>
    </main>
  );
}
