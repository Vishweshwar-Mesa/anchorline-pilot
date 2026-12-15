import Link from "next/link";
import { PageHead } from "../components/ui";

export const revalidate = 300; // static text; only the sidebar "last updated" changes
export const metadata = { title: "Demo walkthrough - Anchorline Capital Pilot" };

export default function DemoPage() {
  return (
    <>
      <main id="main">
        <PageHead eyebrow="Guide" title="Demo walkthrough (about one minute)" sub="A script for recording a short video of the working system. Every page opens without a login." />
        <div className="grid">
          <section className="card col-12">
            <h2>Recording script</h2>
            <ol className="list">
              <li><b>0:00 Owner view.</b> Open <Link href="/owner">/owner</Link>. Read the value, the gain versus $100,000 and versus SPY, the progress toward 20 completed trades, cost versus result, and the rules kept.</li>
              <li><b>0:08 Family view.</b> Open <Link href="/families">/families</Link> (all 14), then <Link href="/family/07">/family/07</Link>. Show the family&apos;s share and the plain sentences under &quot;What we did and why&quot;.</li>
              <li><b>0:15 Karthik view.</b> Open <Link href="/karthik">/karthik</Link>. Show the KPI row and the halt banner (no halt, or which halt is active).</li>
              <li><b>0:18 Committee.</b> Open <Link href="/committee">/committee</Link>. Show one decision record: the news, what the AI said, the score against the bar, every rule check, the size and the outcome; then the trade-offs.</li>
              <li><b>0:20 One trade, end to end.</b> In the Trade ledger, expand &quot;Full written reason&quot; on one row. Click &quot;Open news item&quot; (opens the source in a new tab). Expand &quot;Checks&quot; to show every risk-gate rule that passed. Point at the order ids (client_order_id contains the trade id) and the fills.</li>
              <li><b>0:32 Rejected ideas.</b> Scroll to Rejected candidates and show two reasons (for example &quot;score below threshold&quot; or &quot;possible prompt injection&quot;).</li>
              <li><b>0:38 Learning and cost.</b> Show the source-trust table and its changes, then the cost table and the burn meter with the alert and kill marks.</li>
              <li><b>0:45 Evening report.</b> Open the mailbox of Karthik's address and show the latest &quot;[Anchorline Pilot] Evening report&quot; email: bought, sold, earlier trades, not done and why.</li>
              <li><b>0:52 A condition change being followed.</b> Show a condition-change email sent to the system, its acknowledgement (&quot;APPLIED&quot; or &quot;NOT applied&quot; with the reason), and the new row in Conditions history on <Link href="/karthik#config">/karthik</Link>.</li>
              <li><b>0:58 Admin.</b> Show <Link href="/admin/orders">Orders</Link> (the 15 Dec expired-order diagnosis), <Link href="/admin/runs">Job runs</Link>, <Link href="/admin/roi">Cost and ROI</Link> and <a href="/api/health">/api/health</a>.</li>
            </ol>
          </section>
          <section className="card col-6">
            <h2>How to send a test condition change</h2>
            <ol className="list small">
              <li>From Karthik's address only (other senders are ignored), email the system mailbox.</li>
              <li>Write one clear change, for example: &quot;From now on, no single stock above 5% of the portfolio.&quot; or &quot;Do not buy any energy stocks.&quot;</li>
              <li>Within about 30 minutes the system replies with an acknowledgement: what it understood and whether it was applied.</li>
              <li>A vague request (&quot;be a bit more careful&quot;) is NOT applied; the reply asks a clear question instead.</li>
              <li>The change shows in Conditions history and in the next evening report.</li>
            </ol>
          </section>
          <section className="card col-6">
            <h2>What happens each day (IST)</h2>
            <ul className="list small">
              <li>17:30: read the mailbox (again just before decide).</li>
              <li>18:30 to 19:29: collect news and filings, score them, run the risk gate, queue buys for the US open.</li>
              <li>Right after decide: evening report email (also on quiet days); backup at 19:30.</li>
              <li>20:30 to 21:29: record fills, place stop-loss and take-profit orders.</li>
              <li>00:30 to 01:29: sell what is due before the close (everything on 18 Dec).</li>
              <li>03:30: record results, compare with SPY, update source trust.</li>
              <li>Each window and whether it ran: <Link href="/admin/runs">Job runs</Link>.</li>
            </ul>
          </section>
        </div>
      </main>
    </>
  );
}
