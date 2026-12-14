import { Asset, DailyBar, Snapshot } from "./broker/types";
import { JobContext } from "./jobs/context";

const NOT_COMMON = /\b(ETF|ETN|ETP|Fund|iShares|SPDR|ProShares|Direxion|Invesco QQQ|Warrants?|Rights?|Units?|Preferred|Notes? due|Depositary|Acquisition Corp|Bitcoin|Ether)\b/i;
const LISTED = new Set(["NYSE", "NASDAQ", "AMEX", "BATS", "TXSE"]); // NYSE Arca (ARCA/NYSEARCA) is mostly ETPs; OTC excluded

/** ASSUMED heuristic (Alpaca has no ETF flag): listed on a main exchange and name does not look like a fund/ETP/derivative. */
export function isCommonStock(a: Asset | undefined | null): boolean {
  if (!a || a.class !== "us_equity" || a.status !== "active") return false;
  if (!LISTED.has(a.exchange)) return false;
  return !NOT_COMMON.test(a.name);
}

export interface TickerFacts {
  ticker: string;
  asset: Asset | null;
  price: number | null;
  prevClose: number | null;
  adv20: number | null;
  bars: DailyBar[];
  common: boolean;
  tradable: boolean;
}

export async function assetIndex(ctx: JobContext): Promise<Map<string, Asset>> {
  const cached = await ctx.store.getState<{ at: string; list: [string, string, string, boolean][] }>("assets");
  if (cached && Date.now() - new Date(cached.at).getTime() < 20 * 3_600_000 && cached.list.length) {
    return new Map(cached.list.map(([s, n, e, t]) => [s, { symbol: s, name: n, exchange: e, class: "us_equity", status: "active", tradable: t }]));
  }
  const list = await ctx.broker!.assets();
  await ctx.store.setState("assets", { at: new Date().toISOString(), list: list.map((a) => [a.symbol, a.name, a.exchange, a.tradable]) });
  return new Map(list.map((a) => [a.symbol, a]));
}

export async function tickerFacts(ctx: JobContext, tickers: string[], tradeDate: string): Promise<Map<string, TickerFacts>> {
  const out = new Map<string, TickerFacts>();
  if (!tickers.length || !ctx.broker) return out;
  const idx = await assetIndex(ctx);
  const start = new Date(new Date(tradeDate + "T00:00:00Z").getTime() - 45 * 86_400_000).toISOString().slice(0, 10);
  const end = new Date(tradeDate + "T05:00:00Z").toISOString(); // bars strictly before today's session
  const known = tickers.filter((t) => idx.has(t));
  const bars: Record<string, DailyBar[]> = {};
  for (let i = 0; i < known.length; i += 100) Object.assign(bars, await ctx.broker.dailyBars(known.slice(i, i + 100), start, end));
  const snaps: Record<string, Snapshot> = await ctx.broker.snapshots(known);
  for (const t of tickers) {
    const a = idx.get(t) ?? null;
    const b = (bars[t] ?? []).filter((x) => x.t.slice(0, 10) < tradeDate).sort((x, y) => x.t.localeCompare(y.t));
    const last20 = b.slice(-20);
    const adv20 = last20.length >= 10 ? last20.reduce((s, x) => s + x.c * x.v, 0) / last20.length : null;
    const prevClose = b.length ? b[b.length - 1].c : snaps[t]?.prevClose ?? null;
    const price = snaps[t]?.latestPrice ?? prevClose;
    const f: TickerFacts = { ticker: t, asset: a, price, prevClose, adv20, bars: b, common: isCommonStock(a), tradable: !!a?.tradable };
    out.set(t, f);
    await ctx.store.upsert("ticker_stats", { ticker: t, trade_date: tradeDate, price, prev_close: prevClose, adv20_usd: adv20, tradable: f.tradable, is_common_stock: f.common, name: a?.name ?? null, exchange: a?.exchange ?? null, updated_at: new Date().toISOString() }, "ticker,trade_date");
  }
  return out;
}

/**
 * "Do not chase": move from the last close BEFORE the news to the latest price.
 * Sessions close 16:00 ET (21:00 UTC in December). News during or after session D -> reference is the close before D's reaction.
 */
export function moveSinceNews(f: TickerFacts, publishedAt: string): number | null {
  if (f.price == null) return null;
  const pub = new Date(publishedAt).getTime();
  // a bar's session closes at 21:00Z on its date (EST); reference = last bar that closed before the news
  const before = f.bars.filter((b) => new Date(b.t.slice(0, 10) + "T21:00:00Z").getTime() <= pub);
  // news during session D: D's bar closes after the news, so it is excluded and D-1's close is the reference
  const refClose = before[before.length - 1]?.c ?? f.prevClose;
  if (!refClose) return null;
  return ((f.price - refClose) / refClose) * 100;
}
