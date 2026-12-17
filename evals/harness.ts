/**
 * Eval harness: runs the REAL job code against a mock broker, mock mailbox, mock LLM and fixed news fixtures.
 * No network. The clock is controllable so a whole pilot week can be replayed.
 */
import { MockBroker } from "../lib/broker/mock";
import { readEnv } from "../lib/config";
import { MockMailer } from "../lib/email/transport";
import { JobContext } from "../lib/jobs/context";
import { JsonCall, MockProvider } from "../lib/llm/client";
import { NewsFetcher, RawNews } from "../lib/news/types";
import { MemoryStore } from "../lib/store/memory";
import { PostgresStore } from "../lib/store/postgres";
import { Store } from "../lib/store/types";
import { readFileSync } from "node:fs";

// Each world opens its own in-process Postgres; close them after every test so memory does not build up across the run
// (unclosed instances made later cases 50-100x slower and tripped the 20 s timeout).
const openDbs: { close: () => Promise<void> }[] = [];
/** Close every PGlite opened since the last call. The eval file registers it with afterEach; kept out of here
 * so the harness has no vitest import and `npm run replay` (plain tsx) can load it. */
export async function closeOpenDbs() {
  await Promise.all(openDbs.splice(0).map((d) => d.close().catch(() => undefined)));
}

/** EVAL_STORE=pglite runs every eval against real Postgres (PGlite + the real migration) instead of memory. */
async function makeStore(): Promise<Store> {
  if (process.env.EVAL_STORE !== "pglite") return new MemoryStore();
  const { PGlite } = await import("@electric-sql/pglite");
  const db = new PGlite();
  openDbs.push(db);
  await db.exec(readFileSync("db/migrations/0001_init.sql", "utf8").replace("create extension if not exists pgcrypto;", ""));
  await db.exec("delete from event_type_stats; delete from sources;");
  return new PostgresStore({ query: (sql, params) => db.query(sql, params as any[], { parsers: { 1700: (v: string) => parseFloat(v), 1082: (v: string) => v } }) as any });
}

export const KARTHIK = "squad_1@pg27.mesaschool.co";

export class Clock {
  constructor(public t: Date) {}
  set(iso: string) {
    this.t = new Date(iso);
  }
  now = () => new Date(this.t);
}

export class FixtureFetcher implements NewsFetcher {
  constructor(public id: string, public items: RawNews[] = [], public fail?: string) {}
  async fetch(since: Date, now: Date) {
    if (this.fail) throw new Error(this.fail);
    return this.items.filter((i) => new Date(i.published_at) >= since && new Date(i.published_at) <= now);
  }
}

export type AnalystOverride = Partial<{ ticker: string; event_type: string; direction: string; materiality: number; confidence: number; expected_reaction: "yes" | "no"; specific_event: boolean; thesis: string[]; risk_flags: string[]; source_url: string; unsure: boolean; unsure_reason: string }>;

/** Default mock analyst: reads ticker and URL from the prompt; per-ticker overrides decide the "judgement". */
export function mockAnalyst(byTicker: Record<string, AnalystOverride>, emailParse?: (c: JsonCall<any>) => object) {
  return (c: JsonCall<any>) => {
    if (c.purpose === "email_parse") return JSON.stringify(emailParse ? emailParse(c) : noChange());
    const ticker = c.user.match(/for ticker (\S+?)\.\s*$/m)?.[1] ?? "NONE";
    const url = c.user.match(/^URL: (.+)$/m)?.[1] ?? "";
    const o = byTicker[ticker] ?? { direction: "neutral", materiality: 0.1, confidence: 0.3, expected_reaction: "no" };
    return JSON.stringify({
      ticker,
      event_type: "earnings",
      direction: "bullish",
      materiality: 0.8,
      confidence: 0.8,
      expected_reaction: "yes",
      specific_event: true,
      thesis: ["Results beat expectations.", "Guidance raised above consensus.", "Risk: broad market sell-off."],
      risk_flags: [],
      source_url: url,
      unsure: false,
      unsure_reason: "",
      ...o,
    });
  };
}

export function noChange() {
  return { intent: "no_change", ambiguous: false, clarification_question: "", forbidden_or_unsupported: false, unsupported_detail: "", summary: "no change", changes: emptyChanges(), format: emptyFormat() };
}
export function emptyChanges() {
  return { max_position_pct: null, cash_reserve_pct: null, max_hold_days: null, min_score: null, max_new_entries_per_day: null, stop_pct: null, take_profit_pct: null, sector_blocklist: null, ticker_blocklist: null, ticker_allowlist: null, source_blocklist: null, halt_new_entries: null, flatten_all: null, end_pilot_early: null };
}
export function emptyFormat() {
  return { report_subject_template: null, required_tag: null, report_send_time_ist: null, required_sections: null, recipients: null };
}

export function news(p: Partial<RawNews> & { ticker?: string; id: string }): RawNews {
  return {
    source_id: p.source_id ?? "sec_edgar_8k",
    external_id: p.id,
    url: p.url === undefined ? `https://example.com/news/${p.id}` : p.url,
    headline: p.headline ?? `${p.ticker ?? "ACME"} reports results well above expectations`,
    summary: p.summary ?? "Quarterly revenue and earnings beat consensus; full-year guidance raised.",
    body: p.body ?? "",
    published_at: p.published_at ?? "2026-12-15T11:00:00Z",
    tickers: p.tickers ?? (p.ticker ? [p.ticker] : ["ACME"]),
  };
}

export async function seedSources(store: Store) {
  await store.insert("sources", [
    { id: "sec_edgar_8k", name: "SEC EDGAR 8-K filings", kind: "filing", prior_trust: 0.8, trust: 0.8, n: 0, wins: 0, enabled: true },
    { id: "alpaca_news", name: "Alpaca News (Benzinga)", kind: "aggregator", prior_trust: 0.6, trust: 0.6, n: 0, wins: 0, enabled: true },
    { id: "finnhub", name: "Finnhub", kind: "aggregator", prior_trust: 0.55, trust: 0.55, n: 0, wins: 0, enabled: true },
    { id: "rss_prnewswire", name: "PR Newswire RSS", kind: "rss", prior_trust: 0.45, trust: 0.45, n: 0, wins: 0, enabled: true },
  ]);
  for (const [e, p] of Object.entries({ earnings: 0.6, guidance: 0.6, m_and_a: 0.65, other: 0.3, product: 0.45, legal: 0.4 })) await store.insert("event_type_stats", { event_type: e, prior_trust: p, trust: p, n: 0, wins: 0 });
}

export interface World {
  ctx: JobContext;
  store: Store;
  broker: MockBroker;
  mailer: MockMailer;
  llm: MockProvider;
  clock: Clock;
  fetcher: FixtureFetcher;
}

export async function makeWorld(opts: { analyst?: Record<string, AnalystOverride>; emailParse?: (c: JsonCall<any>) => object; items?: RawNews[]; env?: Record<string, string>; now?: string; noLlm?: boolean } = {}): Promise<World> {
  const store = await makeStore();
  await seedSources(store);
  const broker = new MockBroker();
  for (const [t, price] of Object.entries({ ACME: 50, BETA: 40, GAMMA: 25, DELTA: 80, OILCO: 30, XOM2: 60, SPY: 600 })) broker.addStock(t, price);
  broker.addStock("PENNY", 2);
  broker.addStock("THIN", 20, { adv: 5_000_000 });
  broker.addStock("FUNDX", 30, { name: "FundX Equity ETF" });
  const mailer = new MockMailer();
  const llm = new MockProvider(mockAnalyst(opts.analyst ?? { ACME: {} }, opts.emailParse));
  const clock = new Clock(new Date(opts.now ?? "2026-12-15T13:15:00Z")); // 08:15 ET, 18:45 IST
  const fetcher = new FixtureFetcher("sec_edgar_8k", opts.items ?? [news({ id: "n1", ticker: "ACME" })]);
  const env = readEnv({ PILOT_START: "2026-12-14", PILOT_END: "2026-12-18", DRY_RUN: "false", KARTHIK_EMAIL: KARTHIK, SEND_EMAIL_IN_DRY_RUN: "true", ...(opts.env ?? {}) } as any);
  const ctx: JobContext = { store, broker, llm: opts.noLlm ? null : llm, mailer, fetchers: [fetcher], fetcherErrors: [], finnhub: null, env, now: clock.now, budgetMs: 60_000 };
  return { ctx, store, broker, mailer, llm, clock, fetcher };
}

/** Raw RFC 822 message as Gmail would deliver it (topmost Authentication-Results added by mx.google.com). */
export function rawEmail(o: { from: string; subject: string; body: string; auth?: string | null; extraAuthBelow?: string; messageId?: string }) {
  const auth = o.auth === undefined ? `mx.google.com; dkim=pass header.i=@pg27.mesaschool.co header.s=google header.b=abc; spf=pass (google.com: domain of ${o.from} designates 1.2.3.4 as permitted sender) smtp.mailfrom=${o.from}; dmarc=pass (p=NONE) header.from=pg27.mesaschool.co` : o.auth;
  return [
    "Delivered-To: pilot@gmail.com",
    ...(auth ? [`Authentication-Results: ${auth}`] : []),
    ...(o.extraAuthBelow ? [`Authentication-Results: ${o.extraAuthBelow}`] : []),
    `From: Karthik <${o.from}>`,
    "To: pilot@gmail.com",
    `Subject: ${o.subject}`,
    `Message-ID: <${o.messageId ?? Math.random().toString(36).slice(2)}@mail.gmail.com>`,
    "Date: Tue, 15 Dec 2026 10:00:00 +0000",
    "Content-Type: text/plain; charset=UTF-8",
    "",
    o.body,
  ].join("\r\n");
}
