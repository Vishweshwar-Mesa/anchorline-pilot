"use client";
/**
 * Page motion with GSAP. One component in the root layout animates whatever the page renders:
 * - cards, tiles and trade cards rise in (first screen at once, the rest on scroll),
 * - numbers in KPI tiles count up to their real value (the final text is the server-rendered text),
 * - chart lines draw, bars grow, split bars and meters fill.
 * Nothing is animated when the visitor asks for reduced motion; the page is complete without JS.
 */
import { useGSAP } from "@gsap/react";
import gsap from "gsap";
import { ScrollTrigger } from "gsap/ScrollTrigger";
import { usePathname } from "next/navigation";

gsap.registerPlugin(useGSAP, ScrollTrigger);

const NUM = /-?[\d,]*\.?\d+/;

function countUp(el: HTMLElement) {
  if (el.dataset.counted) return;
  // Only plain text nodes: keep nested markup (e.g. "/ 20") untouched.
  const node = [...el.childNodes].find((n) => n.nodeType === 3 && NUM.test(n.textContent ?? "")) as Text | undefined;
  if (!node) return;
  const text = node.textContent ?? "";
  const m = text.match(NUM);
  if (!m) return;
  const raw = m[0];
  const target = Number(raw.replace(/,/g, ""));
  if (!Number.isFinite(target) || target === 0) return;
  const decimals = raw.includes(".") ? raw.split(".")[1].length : 0;
  const grouped = raw.includes(",");
  const [pre, post] = [text.slice(0, m.index), text.slice((m.index ?? 0) + raw.length)];
  const fmt = (v: number) => pre + (grouped ? v.toLocaleString("en-US", { minimumFractionDigits: decimals, maximumFractionDigits: decimals }) : v.toFixed(decimals)) + post;
  el.dataset.counted = "1";
  const o = { v: 0 };
  gsap.to(o, { v: target, duration: 1.1, ease: "power2.out", onUpdate: () => { node.textContent = fmt(o.v); }, onComplete: () => { node.textContent = text; } });
}

export default function Motion() {
  const path = usePathname();
  useGSAP(
    () => {
      const mm = gsap.matchMedia();
      mm.add("(prefers-reduced-motion: no-preference)", () => {
        const main = document.querySelector("main");
        if (!main) return;
        // Automated browsers (evaluators, crawlers, screenshot tools) never scroll: show them the finished page, no motion.
        if (navigator.webdriver || /HeadlessChrome|bot|crawl|spider|Lighthouse/i.test(navigator.userAgent)) return;
        const blocks = gsap.utils.toArray<HTMLElement>(main.querySelectorAll("[data-anim], .kpi, .card, .tcard, .view-card, .fam-card"));
        const vh = window.innerHeight;
        const above = blocks.filter((b) => b.getBoundingClientRect().top < vh);
        const below = blocks.filter((b) => b.getBoundingClientRect().top >= vh);
        if (above.length) gsap.from(above, { y: 18, autoAlpha: 0, duration: 0.6, ease: "power3.out", stagger: 0.05, clearProps: "transform,opacity,visibility" });
        if (below.length) {
          gsap.set(below, { y: 24, autoAlpha: 0 });
          ScrollTrigger.batch(below, { start: "top 92%", once: true, onEnter: (b) => gsap.to(b, { y: 0, autoAlpha: 1, duration: 0.6, ease: "power3.out", stagger: 0.06, clearProps: "transform,opacity,visibility" }) });
        }

        main.querySelectorAll<HTMLElement>(".kpi-value .num, .kpi-value .gain, .kpi-value .loss, [data-count]").forEach(countUp);

        // Charts: draw solid lines, grow bars, fill meters - each when it scrolls into view.
        const inView = (el: Element, fn: () => void) => ScrollTrigger.create({ trigger: el, start: "top 95%", once: true, onEnter: fn });
        main.querySelectorAll<SVGPathElement>("path.viz-line:not(.dashed), path[data-draw]").forEach((p) => {
          const len = p.getTotalLength?.() ?? 0;
          if (!len) return;
          gsap.set(p, { strokeDasharray: len, strokeDashoffset: len });
          inView(p, () => gsap.to(p, { strokeDashoffset: 0, duration: 1.4, ease: "power2.inOut", onComplete: () => gsap.set(p, { clearProps: "strokeDasharray,strokeDashoffset" }) }));
        });
        main.querySelectorAll("path.viz-line.dashed, .viz-dot, .viz-conn").forEach((el) => { gsap.set(el, { autoAlpha: 0 }); inView(el, () => gsap.to(el, { autoAlpha: 1, duration: 0.6, delay: 0.5 })); });
        main.querySelectorAll(".viz-bar").forEach((el, i) => { gsap.set(el, { scaleY: 0, transformOrigin: "50% 100%" }); inView(el, () => gsap.to(el, { scaleY: 1, duration: 0.7, delay: (i % 12) * 0.03, ease: "power3.out" })); });
        main.querySelectorAll(".hb-fill, .split-seg, .bullet-fill, .scorebar > span, .pipe-fill").forEach((el, i) => { gsap.set(el, { scaleX: 0, transformOrigin: "0% 50%" }); inView(el, () => gsap.to(el, { scaleX: 1, duration: 0.8, delay: (i % 10) * 0.04, ease: "power3.out" })); });

        // Safety net: nothing may stay hidden. Whatever has not been revealed after 1.5 s (a print, a long screenshot,
        // a jump link, a tab opened in the background) is shown at once.
        const reveal = window.setTimeout(() => {
          ScrollTrigger.getAll().forEach((t) => t.kill());
          gsap.to([...below, ...main.querySelectorAll(".viz-dot, .viz-conn, path.viz-line.dashed")], { y: 0, autoAlpha: 1, duration: 0.3, overwrite: true, clearProps: "transform,opacity,visibility" });
          gsap.to(main.querySelectorAll(".viz-bar"), { scaleY: 1, duration: 0.3, overwrite: true });
          gsap.to(main.querySelectorAll(".hb-fill, .split-seg, .bullet-fill, .scorebar > span, .pipe-fill"), { scaleX: 1, duration: 0.3, overwrite: true });
          main.querySelectorAll<SVGPathElement>("path.viz-line:not(.dashed), path[data-draw]").forEach((p) => gsap.to(p, { strokeDashoffset: 0, duration: 0.3, overwrite: true }));
        }, 1500);
        return () => window.clearTimeout(reveal);
      });
      return () => mm.revert();
    },
    { dependencies: [path], revertOnUpdate: true },
  );
  return null;
}
