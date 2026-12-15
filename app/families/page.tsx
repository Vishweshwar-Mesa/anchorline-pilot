import Link from "next/link";
import { loadFamilies } from "@/lib/dashboard/data";
import { Delta, fmtIst, fmtUsd } from "../components/format";
import { Card, PageHead, TableWrap, loadFailed } from "../components/ui";

export const revalidate = 30; // public pages: at most one database read per 30 s per page
export const metadata = { title: "Families - Anchorline Capital Pilot" };

const TITLE = "Families";

export default async function FamiliesPage() {
  const r = await loadFamilies();
  if (!r.ok) return <main id="main"><PageHead title={TITLE} />{loadFailed(r)}</main>;
  const d = r.data;
  return (
    <main id="main">
      <PageHead eyebrow="Views" title={TITLE} sub={<>{d.families.length} families, each with a point-of-contact representative. Each family owns an equal {d.sharePct.toFixed(2)}% of one shared portfolio. {d.recorded ? `Values as of ${fmtIst(d.asOf)}.` : "Values are the starting share until the first update after the US open."}</>} />
      <div className="fam-grid" style={{ marginBottom: 16 }}>
        {d.families.map((f) => (
          <Link key={f.id} href={`/family/${f.id}`} className="fam-card">
            <span className="eyebrow">{f.label}</span>
            <span className="v">{fmtUsd(f.value)}</span>
            <span className="small"><Delta value={d.recorded ? f.pnl : null} kind="usd" unknownReason="not recorded yet" /> <span className="muted xsmall">since the start</span></span>
            <span className="xsmall muted">{f.representative}</span>
          </Link>
        ))}
      </div>
      <div className="grid">
        <Card title="All families in one table" span="col-7">
          <TableWrap caption="Each family's share, value and result">
            <thead><tr><th>Family</th><th>Representative</th><th className="r">Share</th><th className="r">Started at</th><th className="r">Value now</th><th className="r">Gain or loss</th><th></th></tr></thead>
            <tbody>
              {d.families.map((f) => (
                <tr key={f.id}>
                  <td>{f.label}</td>
                  <td className="small">{f.representative}</td>
                  <td className="r">{d.sharePct.toFixed(2)}%</td>
                  <td className="r">{fmtUsd(f.start)}</td>
                  <td className="r">{fmtUsd(f.value)}</td>
                  <td className="r"><Delta value={d.recorded ? f.pnl : null} kind="usd" unknownReason="not recorded yet" /></td>
                  <td><Link href={`/family/${f.id}`}>Open</Link></td>
                </tr>
              ))}
            </tbody>
          </TableWrap>
        </Card>
        <Card title="From 14 families to 50" span="col-5">
          <ul className="list small">
            <li>There is one shared portfolio and one news pipeline. A family&apos;s share is the book divided by the number of families: today $100,000 / {d.families.length} = {fmtUsd(100_000 / d.families.length)} at the start.</li>
            <li>Adding a family is one line in one data file (<span className="mono">lib/dashboard/families.ts</span>). The family page, this index and the navigation pick it up with no other code change.</li>
            <li>The office plans for up to {d.capacity} families. At {d.capacity}, each share would be {(100 / d.capacity).toFixed(2)}% of the book.</li>
            <li>AI and data cost do not grow with the number of families: the news is read and scored once for the whole book. Only the per-family pages and reports grow.</li>
          </ul>
        </Card>
      </div>
    </main>
  );
}
