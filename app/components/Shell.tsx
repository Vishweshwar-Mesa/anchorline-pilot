"use client";
/**
 * App shell: a slim top bar with the brand only, and a fixed left sidebar with grouped navigation.
 * Under 1024px the sidebar becomes a slide-in drawer opened from the top bar. The active page is
 * marked with aria-current. Pages stay complete without JavaScript (the drawer is the only interactive part).
 */
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";
import ThemeToggle from "./ThemeToggle";

type Item = { href: string; label: string; match?: (p: string) => boolean; children?: { href: string; label: string }[] };
type Group = { title: string; items: Item[] };

function groups(families: { id: string; label: string }[]): Group[] {
  return [
    {
      title: "Views",
      items: [
        { href: "/", label: "Overview", match: (p) => p === "/" },
        { href: "/owner", label: "Mr Anand (owner)" },
        { href: "/karthik", label: "Karthik (investment head)" },
        { href: "/committee", label: "Committee", match: (p) => p.startsWith("/committee") || p.startsWith("/decisions") },
        { href: "/families", label: "Families", match: (p) => p === "/families", children: families.map((f) => ({ href: `/family/${f.id}`, label: f.label })) },
      ],
    },
    {
      title: "Admin",
      items: [
        { href: "/admin/orders", label: "Orders" },
        { href: "/admin/runs", label: "Job runs" },
        { href: "/admin/roi", label: "Cost and ROI" },
        { href: "/admin/logs", label: "Logs" },
        { href: "/admin/sources", label: "Sources and learning" },
      ],
    },
    { title: "Guide", items: [{ href: "/demo", label: "Demo walkthrough" }] },
  ];
}

const ICONS: Record<string, string> = {
  "/": "M3 11l9-7 9 7v9a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z",
  "/owner": "M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zm-8 9a8 8 0 0 1 16 0",
  "/karthik": "M4 19h16M6 16V9m6 7V5m6 11v-4",
  "/committee": "M9 11l3 3 8-8M20 12v7a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1h11",
  "/families": "M8 11a3 3 0 1 0 0-6 3 3 0 0 0 0 6zm8 0a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM2 20a6 6 0 0 1 12 0m-2 0a6 6 0 0 1 10 0",
  "/admin/orders": "M5 4h14v16H5zM9 8h6M9 12h6M9 16h4",
  "/admin/runs": "M12 7v5l3 2M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z",
  "/admin/roi": "M12 3v18M17 7H9.5a2.5 2.5 0 0 0 0 5h5a2.5 2.5 0 0 1 0 5H7",
  "/admin/logs": "M4 6h16M4 10h16M4 14h10M4 18h7",
  "/admin/sources": "M4 5h16v4H4zM4 15h16v4H4zM8 9v6m8-6v6",
  "/demo": "M8 5v14l11-7z",
};

function Icon({ href }: { href: string }) {
  return (
    <svg className="nav-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path d={ICONS[href] ?? "M5 12h14"} />
    </svg>
  );
}

export default function Shell({ children, lastUpdated, families }: { children: ReactNode; lastUpdated: string | null; families: { id: string; label: string }[] }) {
  const path = usePathname() ?? "/";
  const [open, setOpen] = useState(false);
  useEffect(() => setOpen(false), [path]);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);
  const active = (it: { href: string; match?: (p: string) => boolean }) => (it.match ? it.match(path) : path === it.href || path.startsWith(`${it.href}/`));
  const updated = lastUpdated
    ? `${new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(lastUpdated))} IST`
    : "not recorded yet";
  return (
    <div className={`shell${open ? " nav-open" : ""}`}>
      <a className="skip" href="#main">Skip to content</a>
      <header className="appbar">
        <button type="button" className="nav-toggle" aria-label={open ? "Close navigation" : "Open navigation"} aria-expanded={open} aria-controls="sidebar" onClick={() => setOpen((v) => !v)}>
          <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d={open ? "M6 6l12 12M18 6L6 18" : "M4 7h16M4 12h16M4 17h16"} /></svg>
        </button>
        <Link className="brand" href="/">Anchorline Capital Pilot</Link>
      </header>
      <aside id="sidebar" className="sidebar" aria-label="Main navigation">
        <nav>
          {groups(families).map((g) => (
            <div key={g.title} className="nav-group">
              <div className="nav-title">{g.title}</div>
              <ul>
                {g.items.map((it) => {
                  const inFamily = !!it.children && (path === "/families" || path.startsWith("/family/"));
                  return (
                    <li key={it.href}>
                      <Link href={it.href} className="nav-link" aria-current={active(it) ? "page" : undefined}>
                        <Icon href={it.href} />
                        <span>{it.label}</span>
                        {it.children ? <span className="nav-count">{it.children.length}</span> : null}
                      </Link>
                      {it.children && inFamily ? (
                        <ul className="nav-sub">
                          {it.children.map((c) => (
                            <li key={c.href}><Link href={c.href} className="nav-link sub" aria-current={path === c.href ? "page" : undefined}>{c.label}</Link></li>
                          ))}
                        </ul>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
        </nav>
        <div className="sidebar-foot">
          <div className="xsmall muted">Last updated <span className="num">{updated}</span></div>
          <ThemeToggle />
        </div>
      </aside>
      <button type="button" className="scrim" aria-label="Close navigation" tabIndex={open ? 0 : -1} onClick={() => setOpen(false)} />
      <div className="content">{children}</div>
    </div>
  );
}
