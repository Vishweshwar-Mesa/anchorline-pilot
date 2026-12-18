import type { Metadata, Viewport } from "next";
import "./globals.css";
import Motion from "./components/Motion";
import Shell from "./components/Shell";
import { loadShell } from "@/lib/dashboard/data";
import { FAMILIES } from "@/lib/dashboard/families";

export const metadata: Metadata = {
  title: "Anchorline Capital Pilot",
  description: "Anchorline Capital news-driven trading pilot dashboard.",
  robots: { index: false, follow: false },
};
export const viewport: Viewport = { width: "device-width", initialScale: 1 };

// Sets the saved theme before paint (no flash). Storage access is wrapped in try/catch.
const THEME_SCRIPT = `try{var t=localStorage.getItem("theme");if(t==="light"||t==="dark")document.documentElement.setAttribute("data-theme",t)}catch(e){}`;

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const shell = await loadShell();
  return (
    <html lang="en-GB" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_SCRIPT }} />
      </head>
      <body>
        <Shell lastUpdated={shell.lastUpdated} families={FAMILIES.map((f) => ({ id: f.id, label: f.label }))}>
          {children}
          <footer className="footer">
            Anchorline Capital trading pilot, 14 to 31 Dec 2026 (extended from 18 Dec), run in an Alpaca paper account. Every figure is read from the pilot database; a dash means the value is not recorded yet.
          </footer>
        </Shell>
        <Motion />
      </body>
    </html>
  );
}
