import Link from "next/link";
import { loadKarthik } from "@/lib/dashboard/data";
import { Delta, fmtIst, fmtUsd } from "./components/format";
import Pipeline, { type Stage } from "./components/Pipeline";
import { Sparkline } from "./components/spark";
import { PageHead, Progress, loadFailed } from "./components/ui";

export const revalidate = 30; // public pages: at most one database read per 30 s per page, so crawlers or refresh loops cannot starve the jobs

/** Today's schedule in IST (Vercel Cron, vercel.json; each fires within its hour). See /admin/runs. */
const SCHEDULE = [
  { at: "17:30", job: "Check email", detail: "follow verified condition changes from Karthik" },
  { at: "18:30", job: "Read the news and decide", detail: "four feeds, score every item, run the risk rules, queue buys (runs within the hour)" },
  { at: "19:30", job: "Evening report", detail: "email to Karthik right after decide, before the open" },
  { at: "20:00", job: "US market opens", detail: "queued buys fill" },
  { at: "20:30", job: "After open", detail: "record fills, set stops, first snapshot" },
  { at: "00:30", job: "Final exits", detail: "sell what is due before the close" },
  { at: "03:30", job: "Settle", detail: "close the day, compare with SPY, update trust" },
];

const GUARDRAILS = [
  ["Paper account only", "Every trading call checks the paper host. The live host is banned from the code."],
  ["The AI has no tools", "The model reads news and returns JSON. Code decides, sizes and places orders."],
  ["Hard limits in code", "10% cap per stock, cash floor, max hold, 2% daily loss and 5% drawdown stops."],
  ["Only verified email", "Instructions are followed only from Karthik's address with a passing signature check."],
  ["Every trade explained", "Each order stores its reason, news link and time. No invented reasons."],
  ["Cost ceiling", "Gemini Flash models first, Claude Haiku or Sonnet only as backup. Alert at $1 and hard stop at $3 a day."],
];

function nextSlot(now = new Date()) {
  const ist = new Date(now.getTime() + 5.5 * 3600_000);
  const mins = ist.getUTCHours() * 60 + ist.getUTCMinutes();
  const toM = (s: string) => { const [h, m] = s.split(":").map(Number); return (h < 12 ? h + 24 : h) * 60 + m; };
  const cur = mins < 12 * 60 ? mins + 24 * 60 : mins;
  return SCHEDULE.findIndex((s) => toM(s.at) > cur);
}

export default async function Home() {
  const r = await loadKarthik();
  if (!r.ok) return <main id="main"><PageHead title="Anchorline Capital Pilot" />{loadFailed(r)}</main>;
  const d = r.ok ? r.data : null;
  const s = d?.summary;
  const f = (label: string) => d?.funnel.find((x) => x.stage === label)?.value ?? null;
  const stages: Stage[] = [
    { key: "news", title: "News in", detail: "4 public feeds", count: f("News items read") },
    { key: "link", title: "Code filter", detail: "linked to a US stock, price, liquidity", count: f("Passed the market screen") },
    { key: "ai", title: "AI analyst", detail: "Gemini Flash-Lite first pass, Gemini Flash on the best; Claude as backup", count: f("Scored by the model"), kind: "ai" },
    { key: "gate", title: "Risk gate", detail: "rules in code, no AI", count: f("Passed every rule") },
    { key: "order", title: "Paper order", detail: "Alpaca paper account", count: f("Bought (filled)") },
    { key: "report", title: "Karthik", detail: "evening email, replies change conditions", count: null, kind: "human" },
  ];
  const next = nextSlot();
  const live = d ? d.jobs.some((j) => j.last_status === "ok" && !j.stale) : false;
  return (
    <>
      <main id="main" className="home">
        <section className="hero" data-anim>
          <div className="hero-glow" aria-hidden="true" />
          <span className={`pill ${live ? "live" : ""}`}><i aria-hidden="true" />{live ? "Running" : "Waiting for the next job"} · pilot 14 to 31 Dec 2026</span>
          <h1 className="hero-title">News in. Reasons out.<br /><span className="hero-accent">Every trade explained.</span></h1>
          <p className="hero-sub">A news-driven trading pilot for Anchorline Capital. It reads public news and SEC filings, scores them with an AI that cannot trade, checks every idea against rules written in code, and places orders in an Alpaca paper account that started with $100,000.</p>
          <div className="hero-cta">
            <Link className="btn primary" href="/karthik">Open Karthik&apos;s view</Link>
            <Link className="btn" href="/committee">Why each trade was made</Link>
            <Link className="btn" href="/demo">One-minute walkthrough</Link>
          </div>
          <dl className="hero-stats">
            <div><dt>Portfolio value</dt><dd className="kpi-value"><span className="num">{fmtUsd(s?.equity ?? 100_000)}</span></dd><span className="muted xsmall">{s?.equity == null ? "starting value" : `as of ${fmtIst(s.asOf)}`}</span></div>
            <div><dt>Versus SPY</dt><dd className="kpi-value"><Delta value={s?.vsSpyPct} unknownReason="after the first close" /></dd><span className="muted xsmall">{s?.vsSpyPct == null ? "after the first close" : "since the start"}</span></div>
            <div><dt>Model cost so far</dt><dd className="kpi-value"><span className="num">{fmtUsd(d?.costStats.totalCost ?? 0)}</span></dd><span className="muted xsmall">{d?.costStats.days ?? 0} day(s) of runs</span></div>
            <div><dt>AI cost today</dt><dd className="kpi-value"><span className="num">{fmtUsd(d?.spendToday ?? 0)}</span></dd><span className="muted xsmall">hard stop at {fmtUsd(d?.cfg.daily_llm_kill_usd ?? 3)}</span></div>
          </dl>
          {s ? <div style={{ marginTop: 12 }}><Progress completed={s.completed} required={s.required} daysLeft={s.daysLeft} open={s.openCount} pilotEnd={s.pilotEnd} /></div> : null}
        </section>

        <section className="home-section">
          <div className="section-head" data-anim><span className="eyebrow">How it works</span><h2>A pipeline, not an agent</h2><p className="muted">Six steps. Only one uses AI, and it can only give an opinion. Counts are today&apos;s, from the database{d?.candDate ? ` (US ${d.candDate})` : ""}.</p></div>
          <Pipeline stages={stages} />
        </section>

        <section className="home-section">
          <div className="section-head" data-anim><span className="eyebrow">Choose a view</span><h2>One system, four readers</h2></div>
          <div className="views four">
            <Link href="/karthik" className="view-card feature">
              <span className="eyebrow">Investment head</span>
              <h3>Karthik</h3>
              <p>Every trade with its reason and news link, results by source, rejected ideas, daily cost, emails and what was done with them.</p>
              <div className="view-preview" aria-hidden="true"><Sparkline values={s?.curve.map((p) => p.portfolioPct) ?? []} />{(s?.curve.length ?? 0) < 2 ? <span className="xsmall muted">chart starts after the first open</span> : null}</div>
              <span className="view-go">Open <span aria-hidden="true">→</span></span>
            </Link>
            <Link href="/owner" className="view-card">
              <span className="eyebrow">Owner</span>
              <h3>Mr Anand</h3>
              <p>The pilot in plain words: value, cost versus result, rules kept, and progress toward 20 trades.</p>
              <span className="view-go">Open <span aria-hidden="true">→</span></span>
            </Link>
            <Link href="/committee" className="view-card">
              <span className="eyebrow">Committee</span>
              <h3>Decisions</h3>
              <p>Why each trade was made, the trade-offs, what was rejected and why, and the conditions changed.</p>
              <span className="view-go">Open <span aria-hidden="true">→</span></span>
            </Link>
            <Link href="/families" className="view-card">
              <span className="eyebrow">Representatives</span>
              <h3>Families</h3>
              <p>Each of the 14 families sees only its own share: value, holdings and what was done, in plain words.</p>
              <span className="view-go">Open <span aria-hidden="true">→</span></span>
            </Link>
          </div>
        </section>

        <section className="home-section split-2">
          <div data-anim>
            <div className="section-head"><span className="eyebrow">Every US trading day (IST)</span><h2>Today&apos;s schedule</h2></div>
            <ol className="timeline">
              {SCHEDULE.map((x, i) => (
                <li key={x.at} className={i < next || next === -1 ? "done" : i === next ? "next" : ""}>
                  <span className="t-time mono">{x.at}</span>
                  <span className="t-dot" aria-hidden="true" />
                  <span><b>{x.job}</b>{i === next ? <span className="chip">next</span> : null}<br /><span className="muted small">{x.detail}</span></span>
                </li>
              ))}
            </ol>
          </div>
          <div data-anim>
            <div className="section-head"><span className="eyebrow">Safety</span><h2>Guardrails in code</h2></div>
            <ul className="guards">
              {GUARDRAILS.map(([t, x]) => <li key={t}><span className="g-icon" aria-hidden="true">✓</span><span><b>{t}</b><br /><span className="muted small">{x}</span></span></li>)}
            </ul>
          </div>
        </section>
      </main>
    </>
  );
}
