"use client";
/** Animated pipeline for the home page: the boxes are the real stages in code, the counts are today's stored values. */
import { useGSAP } from "@gsap/react";
import gsap from "gsap";
import { useRef } from "react";

export type Stage = { key: string; title: string; detail: string; count: number | null; kind?: "ai" | "code" | "human" };

export default function Pipeline({ stages }: { stages: Stage[] }) {
  const root = useRef<HTMLDivElement>(null);
  useGSAP(
    () => {
      const mm = gsap.matchMedia();
      mm.add("(prefers-reduced-motion: no-preference)", () => {
        const nodes = gsap.utils.toArray<HTMLElement>(".pipe-node");
        const tl = gsap.timeline({ repeat: -1, repeatDelay: 1.2 });
        nodes.forEach((n, i) => {
          tl.to(n, { "--glow": 1, duration: 0.25, ease: "power1.out" }, i * 0.45)
            .to(n, { "--glow": 0, duration: 0.6, ease: "power1.in" }, i * 0.45 + 0.3);
        });
        tl.fromTo(".pipe-pulse", { scaleX: 0 }, { scaleX: 1, duration: nodes.length * 0.45, ease: "none", transformOrigin: "0% 50%" }, 0);
      });
      return () => mm.revert();
    },
    { scope: root },
  );
  return (
    <div ref={root} className="pipe" data-anim>
      <div className="pipe-rail" aria-hidden="true"><span className="pipe-pulse" /></div>
      <ol className="pipe-list">
        {stages.map((s, i) => (
          <li key={s.key} className={`pipe-node ${s.kind ?? "code"}`}>
            <span className="pipe-step" aria-hidden="true">{String(i + 1).padStart(2, "0")}</span>
            <b>{s.title}</b>
            <span className="pipe-detail">{s.detail}</span>
            {s.kind === "human" ? (
              <span className="pipe-count"><span className="muted">human decides</span></span>
            ) : (
              <span className="pipe-count"><span data-count>{s.count == null ? "-" : s.count.toLocaleString("en-US")}</span><span className="muted">{s.count == null ? " not run yet" : " today"}</span></span>
            )}
          </li>
        ))}
      </ol>
    </div>
  );
}
