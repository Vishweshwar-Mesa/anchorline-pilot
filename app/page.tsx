import Link from "next/link";
import { TopBar } from "./components/ui";

export default function Home() {
  return (
    <>
      <TopBar />
      <main id="main">
        <div className="page-head">
          <h1>Anchorline Capital pilot</h1>
          <p className="muted">A news-driven paper-trading pilot. Paper money, not investment advice. Choose a view.</p>
        </div>
        <div className="grid">
          <section className="card col-4"><h2><Link href="/karthik">Karthik</Link></h2><p className="small muted">Every trade, its reason and news link, rejected ideas, costs, conditions, emails and system health.</p></section>
          <section className="card col-4"><h2><Link href="/family/07">Family 07</Link></h2><p className="small muted">One family&apos;s share of the portfolio in plain language.</p></section>
          <section className="card col-4"><h2><Link href="/owner">Owner</Link></h2><p className="small muted">One-screen summary for Mr Anand.</p></section>
          <section className="card col-12"><h2><Link href="/demo">Demo walkthrough</Link></h2><p className="small muted">A one-minute script showing the system end to end.</p></section>
        </div>
      </main>
    </>
  );
}
