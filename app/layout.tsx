import type { Metadata, Viewport } from "next";
import "./globals.css";
import Motion from "./components/Motion";

export const metadata: Metadata = {
  title: "Anchorline Capital pilot",
  description: "Paper-trading pilot dashboard. Paper money, not investment advice.",
  robots: { index: false, follow: false },
};
export const viewport: Viewport = { width: "device-width", initialScale: 1 };

// Sets the saved theme before paint (no flash). Storage access is wrapped in try/catch.
const THEME_SCRIPT = `try{var t=localStorage.getItem("theme");if(t==="light"||t==="dark")document.documentElement.setAttribute("data-theme",t)}catch(e){}`;

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en-GB" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_SCRIPT }} />
      </head>
      <body>
        {children}
        <Motion />
        <footer className="footer">
          Anchorline Capital paper-trading pilot, 14 to 18 Dec 2026. Paper money in an Alpaca paper account, not investment advice. Every figure on this page is read from the pilot database; a dash means the value is not recorded yet.
        </footer>
      </body>
    </html>
  );
}
