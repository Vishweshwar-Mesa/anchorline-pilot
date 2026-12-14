import Link from "next/link";
import { TopBar } from "../components/ui";

export const metadata = { title: "Demo walkthrough - Anchorline Capital pilot" };

export default function DemoPage() {
  return (
    <>
      <TopBar active="demo" />
      <main id="main">
        <div className="page-head">
          <h1>Demo walkthrough (about one minute)</h1>
          <p className="muted small">A script for recording a short video of the working system. Everything shown opens without a login.</p>
        </div>
        <div className="grid">
          <section className="card col-12">
            <h2>Recording script</h2>
            <ol className="list">
              <li><b>0:00 Owner view.</b> Open <Link href="/owner">/owner</Link>. Read the value, the return versus $100,000 and versus SPY, and &quot;n of 20 trades&quot;. Point at the badge: paper money, not investment advice.</li>
              <li><b>0:08 Family view.</b> Open <Link href="/family/07">/family/07</Link>. Show the family&apos;s share and the plain sentences under &quot;What we did this week&quot;.</li>
              <li><b>0:15 Karthik view.</b> Open <Link href="/karthik">/karthik</Link>. Show the KPI row and the halt banner (no halt, or which halt is active).</li>
              <li><b>0:20 One trade, end to end.</b> In the Trade ledger, expand &quot;Full written reason&quot; on one row. Click &quot;Open news item&quot; (opens the source in a new tab). Expand &quot;Checks&quot; to show every risk-gate rule that passed. Point at the order ids (client_order_id contains the trade id) and the fills.</li>
              <li><b>0:32 Rejected ideas.</b> Scroll to Rejected candidates and show two reasons (for example &quot;score below threshold&quot; or &quot;possible prompt injection&quot;).</li>
              <li><b>0:38 Learning and cost.</b> Show the source-trust table and its changes, then the cost table and the burn meter with the alert and kill marks.</li>
              <li><b>0:45 Evening report.</b> Open the mailbox of squad_1@pg27.mesaschool.co and show the latest &quot;[Anchorline Pilot] Evening report&quot; email: bought, sold, earlier trades, not done and why.</li>
              <li><b>0:52 A condition change being followed.</b> Show a condition-change email sent to the system, its acknowledgement (&quot;APPLIED&quot; or &quot;NOT applied&quot; with the reason), and the new row in Conditions history on <Link href="/karthik#config">/karthik</Link>.</li>
              <li><b>0:58 Health.</b> Show the System health strip and <a href="/api/health">/api/health</a>.</li>
            </ol>
          </section>
          <section className="card col-6">
            <h2>How to send a test condition change</h2>
            <ol className="list small">
              <li>From squad_1@pg27.mesaschool.co only (other senders are ignored), email the system mailbox.</li>
              <li>Write one clear change, for example: &quot;From now on, no single stock above 5% of the portfolio.&quot; or &quot;Do not buy any energy stocks.&quot;</li>
              <li>Within about 30 minutes the system replies with an acknowledgement: what it understood and whether it was applied.</li>
              <li>A vague request (&quot;be a bit more careful&quot;) is NOT applied; the reply asks a clear question instead.</li>
              <li>The change shows in Conditions history and in the next evening report.</li>
            </ol>
          </section>
          <section className="card col-6">
            <h2>What happens each day (IST)</h2>
            <ul className="list small">
              <li>Every 30 minutes: read the mailbox.</li>
              <li>17:30: collect news and filings.</li>
              <li>18:45: score news, run the risk gate, queue orders for the US open.</li>
              <li>19:30: evening report email (also on quiet days).</li>
              <li>20:30: record fills, place stop-loss and take-profit orders.</li>
              <li>Around 01:10 to 02:05: close-of-day exits (all positions on 18 Dec).</li>
              <li>03:00: record results, compare with SPY, update source trust.</li>
            </ul>
          </section>
        </div>
      </main>
    </>
  );
}
