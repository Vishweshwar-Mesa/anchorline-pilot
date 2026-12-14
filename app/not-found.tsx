import Link from "next/link";
import { TopBar } from "./components/ui";

export default function NotFound() {
  return (
    <>
      <TopBar />
      <main id="main">
        <div className="page-head"><h1>Page not found</h1></div>
        <p>This page does not exist. Try <Link href="/karthik">Karthik</Link>, <Link href="/family/07">Family 07</Link> or <Link href="/owner">Owner</Link>.</p>
      </main>
    </>
  );
}
