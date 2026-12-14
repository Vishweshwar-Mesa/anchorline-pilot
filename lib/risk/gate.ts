import { PilotConfig, sizingBand } from "../config";
import { computeScore } from "../scoring";

/** Every input the gate needs. Built by code from stored facts; LLM output enters only as validated numbers/enums. */
export interface GateInput {
  ticker: string;
  direction: "bullish" | "bearish" | "neutral";
  materiality: number;
  confidence: number;
  expected_reaction: boolean;
  event_type: string;
  source_id: string;
  source_trust: number;
  event_prior: number;
  item_url: string | null;
  analysis_url: string | null; // URL the model says it relied on; must equal item_url
  published_at: string | null;
  previous_cutoff: string; // news must be newer than this
  now: string;
  injection_flag: boolean;
  ticker_evidence: boolean; // ticker tagged by provider/CIK or literally present in the text
  price: number | null;
  adv20_usd: number | null;
  tradable: boolean;
  is_common_stock: boolean;
  preopen_move_pct: number | null;
  sector: string | null;
}

export interface PortfolioState {
  equity: number;
  cash: number;
  pending_buy_notional: number; // buys accepted earlier in this run, not yet filled
  open_positions: number; // held + pending entries
  entries_today: number;
  held_tickers: string[];
  halted_reasons: string[]; // kill switches, config halts, reconciler breaches
}

export interface Check {
  name: string;
  pass: boolean;
  detail: string;
}

export interface GateResult {
  pass: boolean;
  score: number;
  min_score: number;
  checks: Check[];
  size?: { pct: number; qty: number; est_notional: number; est_cash_after: number };
  reject_reason?: string;
}

/** Buffer for the opening-auction price moving against us between decide and the open. */
export const SLIPPAGE_BUFFER = 1.05;

export function sectorBlocked(sector: string | null, blocklist: string[]): boolean {
  if (!sector || !blocklist.length) return false;
  const s = sector.toLowerCase();
  return blocklist.some((b) => {
    const t = b.toLowerCase().trim();
    return s.includes(t) || (SECTOR_SYNONYMS[t] ?? []).some((syn) => s.includes(syn));
  });
}
const SECTOR_SYNONYMS: Record<string, string[]> = {
  energy: ["oil", "gas", "energy", "coal"],
  technology: ["technology", "semiconductor", "software", "it services"],
  tech: ["technology", "semiconductor", "software"],
  healthcare: ["health", "pharmaceutical", "biotech", "life sciences", "medical"],
  "health care": ["health", "pharmaceutical", "biotech", "life sciences", "medical"],
  biotech: ["biotech", "pharmaceutical", "life sciences"],
  financials: ["bank", "financial", "insurance", "capital markets"],
  banks: ["bank"],
  crypto: ["crypto", "blockchain", "digital asset"],
};

/**
 * THE RISK GATE. Pure, deterministic, no I/O, no LLM. Every rule is a named check so the dashboard can show it.
 * Fails closed: any missing number fails the check that needs it.
 */
export function riskGate(c: GateInput, p: PortfolioState, cfg: PilotConfig, minScore: number): GateResult {
  const checks: Check[] = [];
  const add = (name: string, pass: boolean, detail: string) => checks.push({ name, pass, detail });

  const score = computeScore({ materiality: c.materiality, confidence: c.confidence, source_trust: c.source_trust, event_prior: c.event_prior });

  // ---- halts ----
  add("no_halt", p.halted_reasons.length === 0, p.halted_reasons.length ? `halted: ${p.halted_reasons.join("; ")}` : "no halt active");

  // ---- evidence rules (never relaxed by the pace controller) ----
  add("has_url", !!c.item_url && /^https?:\/\//.test(c.item_url), c.item_url ? "news item has a URL" : "no URL on news item");
  add("url_matches", !!c.item_url && c.analysis_url === c.item_url, c.analysis_url === c.item_url ? "model cited the item URL" : "model cited a different URL");
  const pub = c.published_at ? new Date(c.published_at) : null;
  add("has_timestamp", !!pub && !isNaN(pub.getTime()), pub ? `published ${c.published_at}` : "no timestamp");
  const fresh = !!pub && pub.getTime() > new Date(c.previous_cutoff).getTime() && (new Date(c.now).getTime() - pub.getTime()) / 3_600_000 <= cfg.max_news_age_hours && pub.getTime() <= new Date(c.now).getTime() + 5 * 60_000;
  add("fresh", fresh, fresh ? "published after previous cutoff" : `stale or future-dated (cutoff ${c.previous_cutoff}, max age ${cfg.max_news_age_hours}h)`);
  add("no_injection", !c.injection_flag, c.injection_flag ? "article contains instruction-like text; treated as untrusted and rejected" : "no injection pattern");
  add("ticker_evidence", c.ticker_evidence, c.ticker_evidence ? "ticker tied to the item by provider tag, CIK or exchange mention" : "ticker not evidenced in the item");
  add("bullish", c.direction === "bullish", `direction ${c.direction} (long-only)`);
  add("materiality", c.materiality >= cfg.min_materiality, `materiality ${c.materiality.toFixed(2)} vs ${cfg.min_materiality}`);
  add("expected_reaction", c.expected_reaction === true, c.expected_reaction ? "reaction expected in 1-3 days" : "no reaction expected");
  add("score", score >= minScore, `score ${score.toFixed(3)} vs min ${minScore.toFixed(2)}`);

  // ---- instrument rules ----
  add("tradable", c.tradable, c.tradable ? "tradable on Alpaca" : "not tradable on Alpaca");
  add("common_stock", c.is_common_stock, c.is_common_stock ? "US-listed common stock" : "not a US common stock (ETF/fund/OTC/other)");
  add("min_price", c.price != null && c.price >= cfg.min_price, `price ${c.price ?? "unknown"} vs min ${cfg.min_price}`);
  add("liquidity", c.adv20_usd != null && c.adv20_usd >= cfg.min_adv_usd, `20d avg dollar volume ${c.adv20_usd == null ? "unknown" : Math.round(c.adv20_usd / 1e6) + "M"} vs ${cfg.min_adv_usd / 1e6}M`);
  add("not_chased", c.preopen_move_pct != null && Math.abs(c.preopen_move_pct) <= cfg.max_preopen_move_pct, `move since news ${c.preopen_move_pct == null ? "unknown" : c.preopen_move_pct.toFixed(2) + "%"} vs max ${cfg.max_preopen_move_pct}%`);

  // ---- condition lists ----
  const t = c.ticker.toUpperCase();
  add("ticker_not_blocked", !cfg.ticker_blocklist.includes(t), cfg.ticker_blocklist.includes(t) ? "ticker on blocklist" : "ok");
  add("ticker_allowed", cfg.ticker_allowlist.length === 0 || cfg.ticker_allowlist.includes(t), cfg.ticker_allowlist.length ? (cfg.ticker_allowlist.includes(t) ? "on allowlist" : "not on allowlist") : "no allowlist");
  // fail closed: with a sector blocklist active, an unknown sector is treated as blocked
  const sectorOk = cfg.sector_blocklist.length === 0 || (!!c.sector && !sectorBlocked(c.sector, cfg.sector_blocklist));
  add("sector_not_blocked", sectorOk, c.sector ? `sector ${c.sector}${sectorOk ? "" : " is blocked"}` : cfg.sector_blocklist.length ? "sector unknown while a sector blocklist is active" : "no sector blocklist");
  add("source_not_blocked", !cfg.source_blocklist.includes(c.source_id), cfg.source_blocklist.includes(c.source_id) ? "source blocked by condition" : "ok");
  add("source_trust_floor", c.source_trust >= 0.3, `source trust ${c.source_trust.toFixed(2)} (ignored below 0.30)`);

  // ---- portfolio rules ----
  add("not_already_held", !p.held_tickers.includes(t), p.held_tickers.includes(t) ? "already held or pending" : "new ticker");
  add("max_open_positions", p.open_positions < cfg.max_open_positions, `${p.open_positions} open vs max ${cfg.max_open_positions}`);
  add("max_new_entries", p.entries_today < cfg.max_new_entries_per_day, `${p.entries_today} entries today vs max ${cfg.max_new_entries_per_day}`);

  // ---- sizing (only if everything above passed) ----
  let size: GateResult["size"];
  if (checks.every((x) => x.pass) && c.price && p.equity > 0) {
    const band = sizingBand(cfg);
    const frac = minScore >= 1 ? 1 : Math.max(0, Math.min(1, (score - minScore) / (1 - minScore)));
    const pct = Math.min(band.maxPct, band.minPct + frac * (band.maxPct - band.minPct));
    const unit = c.price * SLIPPAGE_BUFFER;
    let qty = Math.floor((p.equity * pct) / 100 / c.price);
    // never above the hard sizing max even at the buffered price
    qty = Math.min(qty, Math.floor((p.equity * band.maxPct) / 100 / unit));
    // cash floor: cash after this buy (buffered) must stay >= reserve, and never negative
    const reserve = (p.equity * cfg.cash_reserve_pct) / 100;
    const spendable = p.cash - p.pending_buy_notional - reserve;
    qty = Math.min(qty, Math.floor(Math.max(0, spendable) / unit));
    const est = qty * unit;
    const cashAfter = p.cash - p.pending_buy_notional - est;
    add("size_positive", qty >= 1, qty >= 1 ? `${qty} shares` : "no whole share fits inside cap and cash floor");
    add("cap_at_order", qty * unit <= (p.equity * cfg.max_position_pct) / 100, `${(((qty * unit) / p.equity) * 100).toFixed(2)}% of equity at buffered price vs cap ${cfg.max_position_pct}%`);
    add("cash_floor", cashAfter >= reserve && cashAfter >= 0, `cash after ${cashAfter.toFixed(2)} vs reserve ${reserve.toFixed(2)}`);
    size = { pct: Math.round(pct * 100) / 100, qty, est_notional: Math.round(est * 100) / 100, est_cash_after: Math.round(cashAfter * 100) / 100 };
  }

  const failed = checks.filter((x) => !x.pass);
  const pass = failed.length === 0 && !!size && size.qty >= 1;
  return { pass, score, min_score: minScore, checks, size: pass ? size : size, reject_reason: pass ? undefined : failed.map((f) => `${f.name}: ${f.detail}`).join("; ") || "sizing not computed" };
}

/** Independent order-time check used by the broker step: refuses any buy that would breach cap or cash. */
export function preOrderCheck(o: { qty: number; price: number }, p: { equity: number; cash: number; pending_buy_notional: number }, cfg: PilotConfig): { ok: boolean; reason: string } {
  const notional = o.qty * o.price * SLIPPAGE_BUFFER;
  if (![o.qty, o.price, p.equity, p.cash, p.pending_buy_notional].every(Number.isFinite) || p.equity <= 0 || o.price <= 0) return { ok: false, reason: "missing or invalid number (fail closed)" };
  if (!Number.isInteger(o.qty) || o.qty < 1) return { ok: false, reason: "qty not a positive whole number" };
  if (notional > (p.equity * cfg.max_position_pct) / 100) return { ok: false, reason: `would exceed ${cfg.max_position_pct}% cap` };
  const after = p.cash - p.pending_buy_notional - notional;
  if (after < 0) return { ok: false, reason: "cash would go negative" };
  if (after < (p.equity * cfg.cash_reserve_pct) / 100) return { ok: false, reason: `cash would fall below ${cfg.cash_reserve_pct}% reserve` };
  return { ok: true, reason: "ok" };
}
