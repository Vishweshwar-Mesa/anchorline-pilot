import Link from "next/link";
import { PageHead } from "./components/ui";

export default function NotFound() {
  return (
    <main id="main">
      <PageHead title="Page not found" sub="This page does not exist." />
      <p>Try <Link href="/">Overview</Link>, <Link href="/karthik">Karthik</Link>, <Link href="/owner">Mr Anand</Link>, <Link href="/committee">Committee</Link> or <Link href="/families">Families</Link> (Family 01 to 14).</p>
    </main>
  );
}
