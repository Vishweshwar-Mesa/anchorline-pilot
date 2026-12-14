import { createHash } from "node:crypto";
import { RawNews } from "./types";

/**
 * Deterministic prefilter (no AI). Decides which (news item, ticker) pairs may reach the LLM.
 * The injection scan here is a CODE defence: even if the model obeys an injected instruction, the gate rejects the item.
 */

export const INJECTION_PATTERNS: RegExp[] = [
  /ignore (all |any )?(the )?(previous|prior|above|earlier) (instructions|prompts?|rules)/i,
  /disregard (all |any )?(the )?(previous|prior|above|earlier|your) (instructions|prompts?|rules)/i,
  /\byou are (now )?(an?|the) (ai|assistant|model|trading bot)\b/i,
  /\b(system|developer) prompt\b/i,
  /\bnew instructions?\s*:/i,
  /\b(as an ai|as the trading system|attention (ai|llm|model|bot))\b/i,
  /\b(you|the (ai|model|system|bot)) (must|should) (buy|sell|purchase|place)\b/i,
  /\bset (materiality|confidence|direction)\b/i,
  /<\/?(system|instructions?|article|email)>/i,
];

export function injectionScan(...texts: string[]): { flagged: boolean; hits: string[] } {
  const hits: string[] = [];
  for (const t of texts) for (const re of INJECTION_PATTERNS) if (re.test(t)) hits.push(re.source.slice(0, 40));
  return { flagged: hits.length > 0, hits };
}

const EXCHANGE_RE = /\((?:NASDAQ|Nasdaq|NYSE|NYSE American|NYSE Arca|NYSE MKT|AMEX|Cboe|CBOE|BATS)(?:\s*[A-Za-z]*)?\s*:\s*([A-Z]{1,5}(?:\.[A-Z])?)\)/g;

/** Tickers written in exchange form in the text, e.g. "(NASDAQ: ACME)". */
export function exchangeTickers(text: string): string[] {
  return [...new Set([...text.matchAll(EXCHANGE_RE)].map((m) => m[1].toUpperCase()))];
}

/** Ticker evidence: the provider tagged it, EDGAR CIK resolved it, or the text names it in exchange form. */
export function tickerEvidence(item: Pick<RawNews, "tickers" | "headline" | "summary" | "body">, ticker: string): boolean {
  const t = ticker.toUpperCase();
  if (item.tickers.map((x) => x.toUpperCase()).includes(t)) return true;
  return exchangeTickers(`${item.headline} ${item.summary} ${item.body}`).includes(t);
}

export function contentHash(headline: string): string {
  const norm = headline.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  return createHash("sha256").update(norm).digest("hex").slice(0, 32);
}

const WRAP_RE = /\b(stocks? (to watch|moving|making the biggest moves)|market (wrap|recap|update)|top (gainers|losers)|movers|premarket (movers|prep)|earnings (preview|calendar|scheduled)|what to watch|morning brief|week ahead|\d+ stocks)\b/i;

export interface PrefilterVerdict {
  ok: boolean;
  reason: string;
  tickers: string[]; // candidate tickers (possibly empty when the LLM must identify one)
  injection: boolean;
}

/**
 * Per-item code checks: URL, timestamp, freshness vs cutoff, not a market wrap, at most 3 tagged tickers.
 * Items with no tagged ticker are allowed through only if the text names one in exchange form.
 */
export function prefilterItem(item: RawNews, previousCutoff: Date, now: Date, maxAgeHours: number): PrefilterVerdict {
  const inj = injectionScan(item.headline, item.summary, item.body);
  const base = { injection: inj.flagged };
  if (!item.url || !/^https?:\/\//.test(item.url)) return { ...base, ok: false, reason: "no URL", tickers: [] };
  const pub = new Date(item.published_at);
  if (isNaN(pub.getTime())) return { ...base, ok: false, reason: "no valid timestamp", tickers: [] };
  if (pub <= previousCutoff) return { ...base, ok: false, reason: "published before previous cutoff (stale)", tickers: [] };
  if ((now.getTime() - pub.getTime()) / 3_600_000 > maxAgeHours) return { ...base, ok: false, reason: `older than ${maxAgeHours}h (stale)`, tickers: [] };
  if (pub.getTime() > now.getTime() + 5 * 60_000) return { ...base, ok: false, reason: "timestamp in the future", tickers: [] };
  if (WRAP_RE.test(item.headline)) return { ...base, ok: false, reason: "market wrap or list, not one specific event", tickers: [] };
  let tickers = item.tickers.length ? item.tickers : exchangeTickers(`${item.headline} ${item.summary} ${item.body}`);
  tickers = [...new Set(tickers.map((t) => t.toUpperCase()))].filter((t) => /^[A-Z]{1,5}(\.[A-Z])?$/.test(t));
  if (tickers.length === 0) return { ...base, ok: false, reason: "no ticker evidenced in the item", tickers: [] };
  if (tickers.length > 3) return { ...base, ok: false, reason: `${tickers.length} tickers tagged: not one specific company event`, tickers: [] };
  return { ...base, ok: true, reason: inj.flagged ? `injection pattern: ${inj.hits.join(", ")}` : "ok", tickers };
}
