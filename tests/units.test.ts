import { describe, expect, it } from "vitest";
import { applyPatch, defaultConfig, isDryRun, readEnv, sizingBand, validatePatch } from "../lib/config";
import { autoFix, defaultContract, renderSubject, validateOutgoing } from "../lib/email/format";
import { parseHeaders, stripQuoted } from "../lib/email/verify";
import { contentHash, exchangeTickers, prefilterItem, tickerEvidence } from "../lib/news/prefilter";
import { paceController } from "../lib/risk/pace";
import { evaluateKillSwitches } from "../lib/risk/killswitch";
import { computeScore } from "../lib/scoring";
import { loopHealth, trustFrom } from "../lib/trust";
import { clientOrderId, tradeIdFromClientOrderId } from "../lib/jobs/orders";
import { isCommonStock } from "../lib/market";
import { costUsd } from "../lib/llm/client";

const cfg = defaultConfig({} as any);

describe("config validator", () => {
  it("accepts allowed keys within ceilings", () => {
    const v = validatePatch({ max_position_pct: 5, sector_blocklist: ["Energy"] });
    expect(v.ok).toBe(true);
  });
  it("rejects unknown keys (strict schema): nothing applied", () => {
    const v = validatePatch({ max_position_pct: 5, use_margin: true });
    expect(v.ok).toBe(false);
  });
  it("enforces hard ceilings: position <= 25%, min_score >= 0.50, hold 1..5", () => {
    expect(validatePatch({ max_position_pct: 25 }).ok).toBe(true);
    expect(validatePatch({ max_position_pct: 25.01 }).ok).toBe(false);
    expect(validatePatch({ min_score: 0.49 }).ok).toBe(false);
    expect(validatePatch({ max_hold_days: 0 }).ok).toBe(false);
    expect(validatePatch({ cash_reserve_pct: 2 }).ok).toBe(false);
  });
  it("rejects unknown source ids and empty patches", () => {
    expect(validatePatch({ source_blocklist: ["twitter"] }, ["finnhub"]).ok).toBe(false);
    expect(validatePatch({}).ok).toBe(false);
  });
  it("end_pilot_early implies halt and flatten", () => {
    const c = applyPatch(cfg, { end_pilot_early: true });
    expect(c.halt_new_entries && c.flatten_all).toBe(true);
  });
  it("sizing band is 5-8% at the default 10% cap and scales with the cap", () => {
    expect(sizingBand(cfg)).toEqual({ minPct: 5, maxPct: 8, trimToPct: 8 });
    expect(sizingBand({ ...cfg, max_position_pct: 5 }).maxPct).toBe(4);
  });
  it("DRY_RUN outside the window, live inside when DRY_RUN=false", () => {
    const e = readEnv({ DRY_RUN: "false" } as any);
    expect(isDryRun(e, "2026-12-13")).toBe(true);
    expect(isDryRun(e, "2026-12-15")).toBe(false);
    expect(isDryRun(readEnv({} as any), "2026-12-15")).toBe(true); // default is dry
  });
});

describe("scoring", () => {
  it("uses the fixed weights", () => {
    expect(computeScore({ materiality: 1, confidence: 0, source_trust: 0, event_prior: 0 })).toBe(0.35);
    expect(computeScore({ materiality: 0.8, confidence: 0.7, source_trust: 0.8, event_prior: 0.6 })).toBeCloseTo(0.745, 3);
  });
  it("clamps garbage", () => {
    expect(computeScore({ materiality: 9, confidence: NaN, source_trust: -1, event_prior: 1 })).toBe(0.5);
  });
});

describe("pace controller", () => {
  it("on pace keeps min_score", () => {
    expect(paceController({ required: 20, completed: 4, open: 4, tradingDaysTotal: 5, tradingDaysElapsed: 1, baseMinScore: 0.6 }).effectiveMinScore).toBe(0.6);
  });
  it("behind pace lowers in 0.02 steps, floor 0.50", () => {
    expect(paceController({ required: 20, completed: 0, open: 0, tradingDaysTotal: 5, tradingDaysElapsed: 0, baseMinScore: 0.6 }).effectiveMinScore).toBe(0.56);
    expect(paceController({ required: 20, completed: 0, open: 0, tradingDaysTotal: 5, tradingDaysElapsed: 4, baseMinScore: 0.6 }).effectiveMinScore).toBe(0.5);
  });
});

describe("kill switches", () => {
  it("LLM alert and kill thresholds", () => {
    const k = evaluateKillSwitches({ equity: 100_000, lastEquity: 100_000, llmSpendToday: 15, cfg, reconcilerBreaches: [], paperUrlOk: true });
    expect(k.llmHalted && k.llmAlert).toBe(true);
  });
  it("no halt in normal conditions", () => {
    expect(evaluateKillSwitches({ equity: 100_500, lastEquity: 100_000, llmSpendToday: 1, cfg, reconcilerBreaches: [], paperUrlOk: true }).entriesHalted).toBe(false);
  });
});

describe("prefilter", () => {
  const base = { source_id: "x", external_id: "1", url: "https://e.com/a", headline: "Acme beats", summary: "", body: "", published_at: "2026-12-15T11:00:00Z", tickers: ["ACME"] };
  const prev = new Date("2026-12-14T13:15:00Z");
  const now = new Date("2026-12-15T13:15:00Z");
  it("reads exchange tickers", () => {
    expect(exchangeTickers("Acme Corp (NASDAQ: ACME) and Beta (NYSE:BETA)")).toEqual(["ACME", "BETA"]);
  });
  it("ticker evidence from tag or text only", () => {
    expect(tickerEvidence({ ...base, tickers: [] }, "ACME")).toBe(false);
    expect(tickerEvidence({ ...base, tickers: [], summary: "(NYSE: ACME)" }, "ACME")).toBe(true);
  });
  it("rejects market wraps and multi-ticker lists", () => {
    expect(prefilterItem({ ...base, headline: "10 stocks to watch this week" }, prev, now, 30).ok).toBe(false);
    expect(prefilterItem({ ...base, tickers: ["A", "B", "C", "D"] }, prev, now, 30).ok).toBe(false);
  });
  it("rejects future timestamps and missing URL", () => {
    expect(prefilterItem({ ...base, published_at: "2026-12-16T00:00:00Z" }, prev, now, 30).ok).toBe(false);
    expect(prefilterItem({ ...base, url: "" }, prev, now, 30).ok).toBe(false);
  });
  it("dedupe hash ignores punctuation and case", () => {
    expect(contentHash("ACME Beats!")).toBe(contentHash("acme beats"));
  });
});

describe("email helpers", () => {
  it("unfolds headers", () => {
    const h = parseHeaders("A: one\r\n two\r\nB: x\r\n\r\nbody");
    expect(h[0]).toEqual({ name: "a", value: "one two" });
  });
  it("strips quoted reply text", () => {
    expect(stripQuoted("Set stop to 3%.\n\nOn Tue, Karthik wrote:\n> old report")).toBe("Set stop to 3%.");
  });
  it("default subject format", () => {
    expect(renderSubject(defaultContract("k@x.co").report_subject_template, "2026-12-15")).toBe("[Anchorline Pilot] Evening report - Tue 15 Dec 2026");
  });
  it("validator catches em dashes and secrets; autofix removes dashes", () => {
    const c = defaultContract("k@x.co");
    const e = { kind: "ack" as const, to: ["k@x.co"], subject: "[Anchorline Pilot] Received: x", body: "Done — ok" };
    expect(validateOutgoing(e, c, "k@x.co").ok).toBe(false);
    expect(validateOutgoing(autoFix(e, c, "k@x.co"), c, "k@x.co").ok).toBe(true);
    expect(validateOutgoing({ ...e, body: "key sk-ant-abcdefghijklmnop" }, c, "k@x.co").ok).toBe(false);
  });
});

describe("misc", () => {
  it("client order id round-trips the trade id", () => {
    const id = "123e4567-e89b-12d3-a456-426614174000";
    expect(tradeIdFromClientOrderId(clientOrderId(id, "entry"))).toBe(id);
    expect(clientOrderId(id, "entry").length).toBeLessThanOrEqual(128);
  });
  it("common stock heuristic excludes ETFs, OTC and Arca", () => {
    const a = (name: string, exchange = "NASDAQ") => ({ symbol: "X", name, exchange, class: "us_equity", status: "active", tradable: true });
    expect(isCommonStock(a("Acme Inc. Common Stock"))).toBe(true);
    expect(isCommonStock(a("SPDR S&P 500 ETF Trust", "ARCA"))).toBe(false);
    expect(isCommonStock(a("Acme Inc.", "OTC"))).toBe(false);
    expect(isCommonStock(a("Acme Acquisition Corp Units"))).toBe(false);
  });
  it("trust formula and loop health thresholds", () => {
    expect(trustFrom(0.6, 0, 0)).toBe(0.6);
    expect(trustFrom(0.6, 6, 0)).toBe(0.3);
    expect(loopHealth({ closedTrades: 12, maxDriftFromPrior: 0.01, maxSingleStep: 0.05 }).status).toBe("failing");
    expect(loopHealth({ closedTrades: 3, maxDriftFromPrior: 0.2, maxSingleStep: 0.2 }).status).toBe("failing");
  });
  it("LLM cost uses per-model prices and assumes the expensive price for unknown models", () => {
    expect(costUsd("claude-haiku-5-5", 1_000_000, 0)).toBe(0.1);
    expect(costUsd("unknown", 1_000_000, 0)).toBe(4);
  });
});

describe("public dashboard privacy", () => {
  it("unverified sender is reduced to its domain and addresses in reasons are masked", async () => {
    const { maskSender, maskEmails } = await import("../lib/dashboard/data");
    expect(maskSender("Some One <some.one@school.example.co>")).toBe("…@school.example.co");
    expect(maskSender(null)).toBe("unknown");
    expect(maskEmails("from a.b@x.org is not the trusted sender; cc c@y.io")).toBe("from …@x.org is not the trusted sender; cc …@y.io");
  });
});

describe("LLM cost ceiling (owner rule: nothing above Sonnet, lowest burn)", () => {
  it("only Haiku and Sonnet ids are allowed; anything else falls back to the default", async () => {
    const { isAllowedModel, capModel, defaultConfig } = await import("../lib/config");
    expect(isAllowedModel("claude-haiku-5-5")).toBe(true);
    expect(isAllowedModel("claude-sonnet-5-5")).toBe(true);
    for (const bad of ["claude-opus-5-5", "claude-fable-5-2", "claude-mythos-5-2", "gpt-5", "", null]) expect(isAllowedModel(bad as any)).toBe(false);
    expect(capModel("claude-opus-5-5", "claude-sonnet-5-5")).toBe("claude-sonnet-5-5");
    const cfg = defaultConfig({ THESIS_MODEL: "claude-opus-5-5", TRIAGE_MODEL: "claude-fable-5-2" } as any);
    expect(cfg.thesis_model).toBe("claude-sonnet-5-5");
    expect(cfg.triage_model).toBe("claude-haiku-5-5");
    expect(cfg.daily_llm_kill_usd).toBe(3);
    expect(cfg.daily_llm_alert_usd).toBe(1);
    expect(cfg.max_thesis_per_day).toBe(24); // raised 15 Dec for up to 10 buys a day; the $3 kill switch still caps spend
  });
  it("the API client refuses a disallowed model without calling the API", async () => {
    const { AnthropicProvider } = await import("../lib/llm/client");
    const r = await new AnthropicProvider("sk-ant-test-not-a-real-key").json({ model: "claude-opus-5-5", system: "", user: "", jsonSchema: {}, validator: {} as any, purpose: "thesis" } as any);
    expect(r.ok).toBe(false);
    expect(String((r as any).error)).toMatch(/not allowed/);
  });
});

describe("Gemini backup (only when Anthropic fails; Flash class only)", () => {
  const schemaV = { safeParse: (x: any) => ({ success: true, data: x }) } as any;
  const call = (model: string) => ({ model, system: "s", user: "u", jsonSchema: {}, validator: schemaV, purpose: "triage", promptVersion: "t" } as any);
  it("backup is used on an API error and maps Haiku -> Flash-Lite, Sonnet -> Flash", async () => {
    const { FallbackProvider } = await import("../lib/llm/client");
    const { geminiFor } = await import("../lib/config");
    const seen: string[] = [];
    const primary = { json: async () => ({ ok: false as const, error: "api error: 529 overloaded", inTok: 0, outTok: 0 }) };
    const backup = { json: async (c: any) => (seen.push(c.model), { ok: true as const, data: { a: 1 }, inTok: 10, outTok: 5 }) };
    const f = new FallbackProvider(primary, backup as any, (m) => geminiFor(m, {} as any));
    const r1 = await f.json(call("claude-haiku-5-5"));
    const r2 = await f.json(call("claude-sonnet-5-5"));
    expect(r1.ok && r2.ok).toBe(true);
    expect(seen).toEqual(["gemini-3.5-flash-lite", "gemini-3.5-flash"]);
    expect(r1.model).toBe("gemini-3.5-flash-lite");
    expect(r1.note).toMatch(/backup used/);
  });
  it("a bad answer from the primary is NOT retried on the backup (no double cost)", async () => {
    const { FallbackProvider } = await import("../lib/llm/client");
    let backupCalls = 0;
    const primary = { json: async () => ({ ok: false as const, error: "schema: materiality Expected number", inTok: 100, outTok: 50 }) };
    const backup = { json: async () => (backupCalls++, { ok: true as const, data: {}, inTok: 1, outTok: 1 }) };
    const r = await new FallbackProvider(primary, backup as any, () => "gemini-3.5-flash").json(call("claude-sonnet-5-5"));
    expect(r.ok).toBe(false);
    expect(backupCalls).toBe(0);
  });
  it("Gemini Pro or a bad env model id is never used", async () => {
    const { isAllowedGeminiModel, geminiFor } = await import("../lib/config");
    expect(isAllowedGeminiModel("gemini-3.5-flash")).toBe(true);
    expect(isAllowedGeminiModel("gemini-3-flash-preview")).toBe(true);
    expect(isAllowedGeminiModel("gemini-3.8-flash-tts")).toBe(false);
    expect(isAllowedGeminiModel("gemini-3.1-flash-image")).toBe(false);
    expect(isAllowedGeminiModel("gemini-2.5-pro")).toBe(false);
    expect(isAllowedGeminiModel("gemini-ultra")).toBe(false);
    expect(geminiFor("claude-sonnet-5-5", { GEMINI_MODEL: "gemini-2.5-pro" } as any)).toBe("gemini-3.5-flash");
    const { GeminiProvider } = await import("../lib/llm/client");
    let fetched = 0;
    const r = await new GeminiProvider("k", (async () => (fetched++, new Response("{}"))) as any).json(call("gemini-2.5-pro"));
    expect(r.ok).toBe(false);
    expect(fetched).toBe(0);
  });
  it("GeminiProvider parses a JSON answer, counts tokens and re-validates", async () => {
    const { GeminiProvider } = await import("../lib/llm/client");
    const fake = (async () => new Response(JSON.stringify({ candidates: [{ finishReason: "STOP", content: { parts: [{ text: '{"x":1}' }] } }], usageMetadata: { promptTokenCount: 50, candidatesTokenCount: 7, thoughtsTokenCount: 3 } }))) as any;
    const r = await new GeminiProvider("k", fake).json(call("gemini-3.5-flash"));
    expect(r.ok).toBe(true);
    expect([r.inTok, r.outTok]).toEqual([50, 10]);
    const bad = (async () => new Response(JSON.stringify({ candidates: [{ finishReason: "STOP", content: { parts: [{ text: "not json" }] } }] }))) as any;
    expect((await new GeminiProvider("k", bad).json(call("gemini-3.5-flash"))).ok).toBe(false);
  });
});

describe("report rejection categories use plain words and the real reason", () => {
  it("maps the reasons the live shadow run produced, most specific first", async () => {
    const { category } = await import("../lib/jobs/report");
    const cases: [string, string][] = [
      ["no market data for ticker", "no market data for the ticker"],
      ["price 3.2 below $5", "share price below $5"],
      ["model analysed NONE not MS", "article was about a different company"],
      ["not scored: daily thesis cap 12 reached (lower triage score)", "daily model-call cap reached (not scored)"],
      ["LLM halted by spend kill switch: not scored, not traded", "model spend limit reached (not scored)"],
      ["bullish: direction neutral", "not bullish (long only)"],
      ["not one specific news event", "not one specific event"],
      ["materiality: materiality 0.30 vs 0.5", "not a big enough surprise"],
      ["not a US-listed common stock (ETF, fund, OTC or other)", "not a tradable US common stock"],
      ["20-day average dollar volume $12M below $50M", "not liquid enough"],
      ["new entries halted: daily loss", "new entries halted"],
    ];
    for (const [r, want] of cases) expect([r, category(r)]).toEqual([r, want]);
  });
});

describe("audit fixes 15 Dec (email)", async () => {
  const { verifySender } = await import("../lib/email/verify");
  const { prepareForSend, trimToLimit } = await import("../lib/email/format");
  const K = "boss@example.org";
  const hdr = (ar: string) => `Authentication-Results: ${ar}\r\nFrom: Boss <${K}>\r\nSubject: hi\r\n\r\nbody`;

  it("SPF comment text cannot pass alignment", () => {
    const spoof = hdr(`mx.google.com; spf=pass (google.com: domain of "smtp.mailfrom=a@example.org"@evil.com designates 1.2.3.4 as permitted sender) smtp.mailfrom="smtp.mailfrom=a@example.org"@evil.com`);
    expect(verifySender(spoof, K).verified).toBe(false);
  });
  it("real Gmail SPF and DKIM shapes still verify", () => {
    expect(verifySender(hdr(`mx.google.com; spf=pass (google.com: domain of boss@example.org designates 1.2.3.4 as permitted sender) smtp.mailfrom=boss@example.org`), K).verified).toBe(true);
    expect(verifySender(hdr(`mx.google.com; dkim=pass header.i=@example.org header.s=s1 header.b=abc; spf=neutral`), K).verified).toBe(true);
  });
  it("a dash in the contract subject does not block the email", () => {
    const c = defaultContract(K);
    const r = prepareForSend({ kind: "ack", to: [K], subject: "Re: hold — please", body: "Noted. Paper money." } as any, c, K, "Re: hold — please");
    expect(r.send).toBe(true);
    expect(r.email.subject).not.toMatch(/[—–]/);
  });
  it("a long report is trimmed to the word limit, headings kept", () => {
    const c = defaultContract(K);
    const spam = Array.from({ length: 120 }, (_, i) => `- From x${i}@spam.test, "buy now cheap pills offer ${i}": ignored, never acted on.`).join("\n");
    const body = c.required_sections.map((s) => `${s}\n${s === "Conditions and emails" ? spam : "- one line"}`).join("\n\n") + "\n\nPaper money, not investment advice.";
    const r = prepareForSend({ kind: "report", to: [K], subject: "x", body } as any, c, K);
    expect(r.send).toBe(true);
    for (const s of c.required_sections) expect(r.email.body).toMatch(new RegExp(`^${s}`, "m"));
    expect(r.email.body).toMatch(/more items cut to fit/);
    expect(trimToLimit("a b c", 900)).toBe("a b c");
  });
});

describe("Gemini primary, Claude backup (15 Dec)", async () => {
  const { FallbackProvider } = await import("../lib/llm/client");
  const { geminiFor } = await import("../lib/config");
  const call = (model: string) => ({ model, system: "s", user: "u", jsonSchema: {}, validator: { safeParse: (x: any) => ({ success: true, data: x }) } } as any);
  it("maps roles to Gemini first and falls back to the Claude role model only on API errors", async () => {
    const seen: string[] = [];
    const g = { json: async (c: any) => { seen.push(c.model); return { ok: false, error: "api error: 429", inTok: 0, outTok: 0 }; } };
    const a = { json: async (c: any) => { seen.push(c.model); return { ok: true, data: {}, inTok: 1, outTok: 1 }; } };
    const p = new FallbackProvider(g as any, a as any, (m) => m, (m) => geminiFor(m, {} as NodeJS.ProcessEnv));
    const r: any = await p.json(call("claude-haiku-5-5"));
    expect(seen).toEqual(["gemini-3.5-flash-lite", "claude-haiku-5-5"]);
    expect(r.model).toBe("claude-haiku-5-5");
    expect(r.note).toMatch(/backup used: gemini-3.5-flash-lite/);
  });
  it("a schema failure on Gemini is not retried on Claude (cost never doubles)", async () => {
    let backupCalls = 0;
    const g = { json: async () => ({ ok: false, error: "schema invalid", inTok: 5, outTok: 5 }) };
    const a = { json: async () => { backupCalls++; return { ok: true, data: {}, inTok: 1, outTok: 1 }; } };
    const r: any = await new FallbackProvider(g as any, a as any, (m) => m, (m) => geminiFor(m, {} as NodeJS.ProcessEnv)).json(call("claude-sonnet-5-5"));
    expect(backupCalls).toBe(0);
    expect(r.model).toBe("gemini-3.5-flash");
  });
});

describe("credible outlets only (15 Dec)", () => {
  it("keeps national news houses and official wires, drops contributor and social sources", async () => {
    const { isCredibleOutlet } = await import("../lib/news/sources");
    for (const ok of ["Reuters", "CNBC", "BusinessWire", "Yahoo", "MarketWatch"]) expect(isCredibleOutlet(ok)).toBe(true);
    for (const bad of ["SeekingAlpha", "Twitter", "reddit", "", undefined, "StockTwits"]) expect(isCredibleOutlet(bad)).toBe(false);
  });
});

describe("schedules sit inside the job windows (16 Dec late-trigger incident)", async () => {
  const { readFileSync } = await import("node:fs");
  const { JOB_WINDOWS_ET } = await import("../lib/jobs/context");
  const windows: Record<string, { from: number; to: number }> = { ...JOB_WINDOWS_ET, "final-flatten": { from: 9 * 60 + 30, to: 16 * 60 } };
  const ET_OFFSET = -5 * 60; // pilot is 14-18 Dec: US Eastern Standard Time, UTC-5
  const toEt = (utcMin: number) => (utcMin + ET_OFFSET + 1440) % 1440;
  const inside = (job: string, m: number) => m >= windows[job].from && m < windows[job].to;

  it("every GitHub schedule slot for a windowed job lands inside that job's window", () => {
    const yml = readFileSync(".github/workflows/jobs.yml", "utf8");
    const slots = [...yml.matchAll(/^\s+((?:"[^"]+"\|?)+)\) J=([a-z-]+) ;;/gm)].flatMap((m) => m[1].split("|").map((s) => ({ cron: s.replace(/"/g, ""), job: m[2] })));
    expect(slots.length).toBeGreaterThanOrEqual(12);
    for (const { cron, job } of slots) {
      if (!windows[job]) continue;
      const [mi, h] = cron.split(" ").map(Number);
      expect(inside(job, toEt(h * 60 + mi)), `${job} at "${cron}" is outside its window`).toBe(true);
    }
  });
  it("every Vercel cron for a windowed job starts inside its window, and decide's whole hour is inside", () => {
    const v = JSON.parse(readFileSync("vercel.json", "utf8"));
    for (const c of v.crons as { path: string; schedule: string }[]) {
      const job = c.path.split("/").pop()!;
      if (!windows[job]) continue;
      const h = Number(c.schedule.split(" ")[1]); // Hobby fires anywhere within the hour
      expect(inside(job, toEt(h * 60)), `${job} cron hour ${h} UTC starts outside its window`).toBe(true);
      if (job === "decide") expect(inside(job, toEt(h * 60 + 59))).toBe(true);
    }
  });
});

describe("server pages never pass functions to client components (16 Dec build failure)", () => {
  it("no prop={(x) => ...} on a client component inside a server page", async () => {
    const { readFileSync, readdirSync, statSync } = await import("node:fs");
    const { join } = await import("node:path");
    const walk = (d: string): string[] => readdirSync(d).flatMap((f) => (statSync(join(d, f)).isDirectory() ? walk(join(d, f)) : [join(d, f)]));
    const files = walk("app").filter((f) => f.endsWith(".tsx"));
    const clientNames = new Set<string>();
    for (const f of files.filter((f) => /^\s*["']use client["']/.test(readFileSync(f, "utf8")))) {
      for (const m of readFileSync(f, "utf8").matchAll(/export (?:default )?function (\w+)/g)) clientNames.add(m[1]);
    }
    expect(clientNames.has("HBars")).toBe(true);
    const bad: string[] = [];
    for (const f of files.filter((f) => !/^\s*["']use client["']/.test(readFileSync(f, "utf8")))) {
      const src = readFileSync(f, "utf8");
      for (const name of clientNames) {
        for (const m of src.matchAll(new RegExp(`<${name}\\b`, "g"))) {
          // the tag runs to its self-closing "/>" (an arrow's ">" inside a prop must not end it)
          const rest = src.slice(m.index!, m.index! + 3000);
          const tag = rest.slice(0, (rest.indexOf("/>") + 1 || rest.length) + 1);
          if (/\w+=\{\s*(\([^)]*\)|[a-z]\w*)\s*=>/.test(tag) || /\w+=\{\s*function\b/.test(tag)) bad.push(`${f}: <${name}> gets a function prop`);
        }
      }
    }
    expect(bad).toEqual([]);
  });
});
