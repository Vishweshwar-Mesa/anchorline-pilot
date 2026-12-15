import { XMLParser } from "fast-xml-parser";
import { ALPACA_DATA_HOST } from "../config";
import { NewsFetcher, RawNews, stripHtml } from "./types";

const xml = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: "@_", textNodeName: "#text" });
const arr = <T>(x: T | T[] | undefined): T[] => (x === undefined ? [] : Array.isArray(x) ? x : [x]);
const txt = (x: any): string => (typeof x === "string" ? x : x?.["#text"] ?? "");

// ---------------- SEC EDGAR 8-K (official, free; User-Agent required; 10 req/s) ----------------
let tickerMapCache: { at: number; map: Map<number, string> } | null = null;
export async function secTickerMap(ua: string): Promise<Map<number, string>> {
  if (tickerMapCache && Date.now() - tickerMapCache.at < 6 * 3_600_000) return tickerMapCache.map;
  const res = await fetch("https://www.sec.gov/files/company_tickers.json", { headers: { "User-Agent": ua, Accept: "application/json" }, signal: AbortSignal.timeout(15_000) });
  if (!res.ok) throw new Error(`sec ticker map ${res.status}`);
  const j: Record<string, { cik_str: number; ticker: string }> = await res.json();
  const map = new Map<number, string>();
  for (const v of Object.values(j)) if (!map.has(v.cik_str)) map.set(v.cik_str, v.ticker.toUpperCase());
  tickerMapCache = { at: Date.now(), map };
  return map;
}

const MATERIAL_ITEMS = ["1.01", "1.02", "2.01", "2.02", "2.05", "2.06", "3.01", "4.02", "5.02", "7.01", "8.01"];

export class EdgarFetcher implements NewsFetcher {
  id = "sec_edgar_8k";
  constructor(private ua: string) {
    if (!ua || !/@/.test(ua)) throw new Error("SEC_USER_AGENT must include a contact email");
  }
  async fetch(since: Date): Promise<RawNews[]> {
    const map = await secTickerMap(this.ua);
    const out: RawNews[] = [];
    const seen = new Set<string>();
    for (let start = 0; start < 400; start += 100) {
      const url = `https://www.sec.gov/cgi-bin/browse-edgar?action=getcurrent&type=8-K&company=&dateb=&owner=include&start=${start}&count=100&output=atom`;
      const res = await fetch(url, { headers: { "User-Agent": this.ua, Accept: "application/atom+xml" }, signal: AbortSignal.timeout(15_000) });
      if (!res.ok) throw new Error(`edgar ${res.status}`);
      const body = new TextDecoder("latin1").decode(await res.arrayBuffer());
      const feed = xml.parse(body)?.feed;
      const entries = arr<any>(feed?.entry);
      if (!entries.length) break;
      let older = false;
      for (const e of entries) {
        const title = txt(e.title);
        const m = title.match(/^(8-K(?:\/A)?) - (.+?) \((\d{10})\) \((Filer|Subject)\)/);
        if (!m || m[1] !== "8-K") continue;
        const updated = new Date(txt(e.updated));
        if (updated < since) {
          older = true;
          continue;
        }
        const cik = Number(m[3]);
        const ticker = map.get(cik);
        const idText = txt(e.id);
        const acc = idText.match(/accession-number=([\d-]+)/)?.[1] ?? idText;
        const key = `${acc}:${cik}`;
        if (seen.has(key) || !ticker) continue;
        seen.add(key);
        const summary = stripHtml(txt(e.summary));
        const items = [...summary.matchAll(/Item (\d\.\d\d)/g)].map((x) => x[1]);
        if (!items.some((i) => MATERIAL_ITEMS.includes(i))) continue;
        const link = arr<any>(e.link).find((l) => l["@_rel"] === "alternate")?.["@_href"] ?? arr<any>(e.link)[0]?.["@_href"];
        out.push({
          source_id: this.id,
          external_id: key,
          url: link,
          headline: `8-K: ${m[2]} (${ticker}) ${items.map((i) => `Item ${i}`).join(", ")}`,
          summary,
          body: summary,
          published_at: updated.toISOString(),
          tickers: [ticker],
          raw: { cik, items, accession: acc },
        });
      }
      if (older) break;
    }
    return out;
  }
}

/** Best-effort: pull the press-release exhibit text (EX-99.1) for an 8-K so the analyst sees substance, not only item numbers. */
export async function enrichEdgar(item: RawNews, ua: string): Promise<RawNews> {
  try {
    const idx = await fetch(item.url, { headers: { "User-Agent": ua }, signal: AbortSignal.timeout(8_000) });
    if (!idx.ok) return item;
    const html = await idx.text();
    const ex = html.match(/href="(\/Archives\/edgar\/data\/[^"]+\.htm)"[^>]*>[^<]*<\/a><\/td>\s*<td[^>]*>\s*EX-99\.1/i)?.[1] ?? html.match(/<td[^>]*>EX-99\.1<\/td>[\s\S]{0,400}?href="(\/Archives\/edgar\/data\/[^"]+)"/i)?.[1];
    const doc = ex ?? html.match(/href="(\/Archives\/edgar\/data\/[^"]+\.htm)"/i)?.[1];
    if (!doc) return item;
    const d = await fetch(`https://www.sec.gov${doc}`, { headers: { "User-Agent": ua }, signal: AbortSignal.timeout(8_000) });
    if (!d.ok) return item;
    const text = stripHtml(await d.text()).slice(0, 5000);
    return { ...item, body: `${item.summary}\n${text}` };
  } catch {
    return item;
  }
}

// ---------------- Alpaca News (Benzinga) ----------------
export class AlpacaNewsFetcher implements NewsFetcher {
  id = "alpaca_news";
  constructor(private keyId: string, private secret: string) {
    if (!keyId || !secret) throw new Error("Alpaca keys not set");
  }
  async fetch(since: Date, now: Date): Promise<RawNews[]> {
    const out: RawNews[] = [];
    let token: string | undefined;
    for (let page = 0; page < 12; page++) {
      const url = `https://${ALPACA_DATA_HOST}/v1beta1/news?start=${since.toISOString()}&end=${now.toISOString()}&limit=50&sort=desc&include_content=true&exclude_contentless=false${token ? `&page_token=${token}` : ""}`;
      const res = await fetch(url, { headers: { "APCA-API-KEY-ID": this.keyId, "APCA-API-SECRET-KEY": this.secret }, signal: AbortSignal.timeout(15_000) });
      if (res.status === 403) throw new Error("alpaca news 403: not available on this data plan");
      if (!res.ok) throw new Error(`alpaca news ${res.status}`);
      const j = await res.json();
      for (const n of j.news ?? []) {
        if (!n.url) continue;
        out.push({
          source_id: this.id,
          external_id: String(n.id),
          url: n.url,
          headline: n.headline ?? "",
          summary: stripHtml(n.summary ?? ""),
          body: stripHtml(n.content ?? "").slice(0, 6000),
          published_at: new Date(n.created_at).toISOString(),
          tickers: (n.symbols ?? []).map((s: string) => s.toUpperCase()),
          raw: { author: n.author, source: n.source, updated_at: n.updated_at },
        });
      }
      token = j.next_page_token ?? undefined;
      if (!token) break;
    }
    return out;
  }
}

// ---------------- Finnhub (free tier: general + merger news; company-news per symbol) ----------------
/**
 * Outlets accepted from the Finnhub feed: national news houses, wire services and the official press-release wires.
 * Contributor platforms and social posts (e.g. SeekingAlpha contributor pieces) are dropped before scoring.
 */
export const CREDIBLE_OUTLETS = ["reuters", "cnbc", "bloomberg", "wsj", "wall street journal", "marketwatch", "barron", "financial times", "ft.com", "associated press", "ap news", "yahoo", "businesswire", "business wire", "globenewswire", "prnewswire", "pr newswire", "nasdaq", "dow jones", "the economist", "new york times", "fortune", "forbes"];
export function isCredibleOutlet(name: unknown) {
  const s = String(name ?? "").toLowerCase().replace(/\s+/g, " ");
  return s.length > 0 && CREDIBLE_OUTLETS.some((o) => s.includes(o));
}

export class FinnhubFetcher implements NewsFetcher {
  id = "finnhub";
  constructor(private key: string) {
    if (!key) throw new Error("FINNHUB_API_KEY not set");
  }
  private map(n: any): RawNews | null {
    if (!n.url || !n.datetime) return null;
    if (!isCredibleOutlet(n.source)) return null; // not a recognised news house or official wire
    const rel = String(n.related ?? "")
      .split(",")
      .map((s) => s.trim().toUpperCase())
      .filter((s) => /^[A-Z]{1,5}(\.[A-Z])?$/.test(s));
    return { source_id: this.id, external_id: String(n.id), url: n.url, headline: n.headline ?? "", summary: n.summary ?? "", body: n.summary ?? "", published_at: new Date(n.datetime * 1000).toISOString(), tickers: rel, raw: { source: n.source, category: n.category } };
  }
  async fetch(since: Date): Promise<RawNews[]> {
    const out: RawNews[] = [];
    for (const cat of ["general", "merger"]) {
      const res = await fetch(`https://finnhub.io/api/v1/news?category=${cat}&token=${this.key}`, { signal: AbortSignal.timeout(15_000) });
      if (!res.ok) throw new Error(`finnhub ${cat} ${res.status}`);
      for (const n of await res.json()) {
        const m = this.map(n);
        if (m && new Date(m.published_at) >= since) out.push(m);
      }
    }
    return out;
  }
  async companyNews(symbol: string, from: string, to: string): Promise<RawNews[]> {
    const res = await fetch(`https://finnhub.io/api/v1/company-news?symbol=${encodeURIComponent(symbol)}&from=${from}&to=${to}&token=${this.key}`, { signal: AbortSignal.timeout(15_000) });
    if (!res.ok) throw new Error(`finnhub company-news ${res.status}`);
    return (await res.json()).map((n: any) => this.map(n)).filter(Boolean).map((m: RawNews) => ({ ...m, tickers: m.tickers.length ? m.tickers : [symbol] }));
  }
  async profileSector(symbol: string): Promise<string | null> {
    const res = await fetch(`https://finnhub.io/api/v1/stock/profile2?symbol=${encodeURIComponent(symbol)}&token=${this.key}`, { signal: AbortSignal.timeout(15_000) });
    if (!res.ok) return null;
    const j = await res.json();
    return j?.finnhubIndustry || null;
  }
}

// ---------------- PR Newswire public RSS ----------------
export class PrNewswireFetcher implements NewsFetcher {
  id = "rss_prnewswire";
  async fetch(since: Date): Promise<RawNews[]> {
    const res = await fetch("https://www.prnewswire.com/rss/news-releases-list.rss", { headers: { "User-Agent": "AnchorlinePilot/1.0 (paper-trading research)" }, signal: AbortSignal.timeout(15_000) });
    if (!res.ok) throw new Error(`prnewswire ${res.status}`);
    const items = arr<any>(xml.parse(await res.text())?.rss?.channel?.item);
    const out: RawNews[] = [];
    for (const it of items) {
      const pub = new Date(txt(it.pubDate));
      if (isNaN(pub.getTime()) || pub < since) continue;
      const desc = stripHtml(txt(it.description));
      out.push({ source_id: this.id, external_id: txt(it.guid) || txt(it.link), url: txt(it.link), headline: stripHtml(txt(it.title)), summary: desc, body: desc, published_at: pub.toISOString(), tickers: [] });
    }
    return out;
  }
}
