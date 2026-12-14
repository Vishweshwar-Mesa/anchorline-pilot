"use client";
import { useEffect, useState } from "react";

type Theme = "light" | "dark";

function current(): Theme {
  const set = document.documentElement.getAttribute("data-theme");
  if (set === "light" || set === "dark") return set;
  return window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

/** Switches the theme and remembers it. Storage may be blocked (private mode): always in try/catch. */
export default function ThemeToggle() {
  const [theme, setTheme] = useState<Theme | null>(null);
  useEffect(() => setTheme(current()), []);
  const next: Theme = theme === "dark" ? "light" : "dark";
  return (
    <button
      type="button"
      className="theme-toggle"
      aria-label={theme ? `Switch to ${next} theme` : "Switch theme"}
      onClick={() => {
        const t = current() === "dark" ? "light" : "dark";
        document.documentElement.setAttribute("data-theme", t);
        try {
          localStorage.setItem("theme", t);
        } catch {
          /* storage unavailable: theme still applies for this page */
        }
        setTheme(t);
      }}
    >
      {theme === "dark" ? "Light theme" : theme === "light" ? "Dark theme" : "Theme"}
    </button>
  );
}
