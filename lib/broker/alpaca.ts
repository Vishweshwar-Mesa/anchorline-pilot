import { ALPACA_DATA_HOST, ALPACA_PAPER_HOST } from "../config";
import { Account, Asset, Broker, BrokerOrder, DailyBar, OrderRequest, Position, Snapshot } from "./types";

export class PaperUrlError extends Error {
  constructor(url: string | undefined) {
    let host = "nothing";
    try {
      host = url ? new URL(url).host : "nothing";
    } catch {
      host = "an invalid URL";
    }
    super(`REFUSING TO RUN: Alpaca base URL is not the paper trading URL (got ${host})`);
  }
}

/** Throws unless the URL is exactly the Alpaca PAPER trading host over https. Called before EVERY trading request. */
export function assertPaperUrl(url: string | undefined): string {
  let u: URL;
  try {
    u = new URL(url ?? "");
  } catch {
    throw new PaperUrlError(url);
  }
  if (u.protocol !== "https:" || u.host !== ALPACA_PAPER_HOST || u.username || u.password) throw new PaperUrlError(url);
  return `https://${ALPACA_PAPER_HOST}`;
}

function assertDataUrl(url: string) {
  const u = new URL(url);
  if (u.protocol !== "https:" || u.host !== ALPACA_DATA_HOST) throw new Error(`refusing non-data host ${u.host}`);
}

const num = (v: any): number => (v === null || v === undefined || v === "" ? NaN : Number(v));

function mapOrder(o: any): BrokerOrder {
  return {
    id: o.id,
    client_order_id: o.client_order_id,
    symbol: o.symbol,
    side: o.side,
    qty: num(o.qty),
    type: o.type ?? o.order_type,
    time_in_force: o.time_in_force,
    order_class: o.order_class,
    status: o.status,
    filled_qty: num(o.filled_qty) || 0,
    filled_avg_price: o.filled_avg_price == null ? null : num(o.filled_avg_price),
    filled_at: o.filled_at ?? null,
    submitted_at: o.submitted_at,
    limit_price: o.limit_price == null ? null : num(o.limit_price),
    stop_price: o.stop_price == null ? null : num(o.stop_price),
    legs: Array.isArray(o.legs) ? o.legs.map(mapOrder) : undefined,
  };
}

export class AlpacaPaperBroker implements Broker {
  readonly name = "alpaca-paper";
  private base: string;
  private dataBase = `https://${ALPACA_DATA_HOST}`;

  constructor(private keyId: string, private secret: string, baseUrl: string | undefined) {
    this.base = assertPaperUrl(baseUrl);
    if (!keyId || !secret) throw new Error("ALPACA_KEY_ID / ALPACA_SECRET_KEY not set");
  }

  static fromEnv(env: NodeJS.ProcessEnv = process.env) {
    return new AlpacaPaperBroker(env.ALPACA_KEY_ID ?? "", env.ALPACA_SECRET_KEY ?? "", env.ALPACA_BASE_URL);
  }

  private headers() {
    return { "APCA-API-KEY-ID": this.keyId, "APCA-API-SECRET-KEY": this.secret, "Content-Type": "application/json" };
  }

  private async trade(path: string, init: RequestInit = {}): Promise<any> {
    const url = assertPaperUrl(this.base) + path; // re-asserted on every call
    const res = await fetch(url, { ...init, headers: this.headers(), cache: "no-store", signal: AbortSignal.timeout(20_000) });
    if (res.status === 404) return null;
    const text = await res.text();
    if (!res.ok) throw new Error(`alpaca ${init.method ?? "GET"} ${path.split("?")[0]} -> ${res.status}: ${text.slice(0, 300)}`);
    return text ? JSON.parse(text) : null;
  }

  private async data(path: string): Promise<any> {
    const url = this.dataBase + path;
    assertDataUrl(url);
    const res = await fetch(url, { headers: this.headers(), cache: "no-store", signal: AbortSignal.timeout(20_000) });
    const text = await res.text();
    if (!res.ok) throw new Error(`alpaca-data ${path.split("?")[0]} -> ${res.status}: ${text.slice(0, 200)}`);
    return JSON.parse(text);
  }

  async account(): Promise<Account> {
    const a = await this.trade("/v2/account");
    return { equity: num(a.equity), last_equity: num(a.last_equity), cash: num(a.cash), status: a.status };
  }
  async positions(): Promise<Position[]> {
    const ps = (await this.trade("/v2/positions")) ?? [];
    return ps.map((p: any) => ({
      symbol: p.symbol,
      qty: num(p.qty),
      market_value: num(p.market_value),
      avg_entry_price: num(p.avg_entry_price),
      current_price: num(p.current_price),
    }));
  }
  async openOrders(): Promise<BrokerOrder[]> {
    return ((await this.trade("/v2/orders?status=open&nested=true&limit=500")) ?? []).map(mapOrder);
  }
  async orderByClientId(cid: string): Promise<BrokerOrder | null> {
    const o = await this.trade(`/v2/orders:by_client_order_id?client_order_id=${encodeURIComponent(cid)}&nested=true`);
    return o ? mapOrder(o) : null;
  }
  async submitOrder(req: OrderRequest): Promise<BrokerOrder> {
    if (req.side === "buy" && req.order_class) throw new Error("only plain buys allowed");
    if (!Number.isInteger(req.qty) || req.qty <= 0) throw new Error("qty must be a positive whole number");
    const body: any = { ...req, qty: String(req.qty) };
    if (req.limit_price) body.limit_price = req.limit_price.toFixed(2);
    if (req.take_profit) body.take_profit = { limit_price: req.take_profit.limit_price.toFixed(2) };
    if (req.stop_loss) body.stop_loss = { stop_price: req.stop_loss.stop_price.toFixed(2) };
    return mapOrder(await this.trade("/v2/orders", { method: "POST", body: JSON.stringify(body) }));
  }
  async cancelOrder(id: string): Promise<void> {
    await this.trade(`/v2/orders/${encodeURIComponent(id)}`, { method: "DELETE" });
  }
  async calendar(start: string, end: string): Promise<string[]> {
    const c = (await this.trade(`/v2/calendar?start=${start}&end=${end}`)) ?? [];
    return c.map((d: any) => d.date);
  }
  async asset(symbol: string): Promise<Asset | null> {
    const a = await this.trade(`/v2/assets/${encodeURIComponent(symbol)}`);
    if (!a) return null;
    return { symbol: a.symbol, name: a.name ?? "", exchange: a.exchange, class: a.class, status: a.status, tradable: !!a.tradable };
  }
  async assets(): Promise<Asset[]> {
    const list = (await this.trade("/v2/assets?status=active&asset_class=us_equity")) ?? [];
    return list.map((a: any) => ({ symbol: a.symbol, name: a.name ?? "", exchange: a.exchange, class: a.class, status: a.status, tradable: !!a.tradable }));
  }
  async snapshots(symbols: string[]): Promise<Record<string, Snapshot>> {
    if (!symbols.length) return {};
    const out: Record<string, Snapshot> = {};
    for (let i = 0; i < symbols.length; i += 100) {
      const chunk = symbols.slice(i, i + 100);
      const j = await this.data(`/v2/stocks/snapshots?symbols=${chunk.map(encodeURIComponent).join(",")}&feed=iex`);
      for (const [s, v] of Object.entries<any>(j ?? {})) {
        out[s] = {
          latestPrice: v?.latestTrade?.p ?? v?.dailyBar?.c ?? null,
          latestTradeAt: v?.latestTrade?.t ?? null,
          prevClose: v?.prevDailyBar?.c ?? null,
        };
      }
    }
    return out;
  }
  /** Consolidated (SIP) daily bars; `end` is forced to at least 16 minutes ago as the free plan requires. */
  async dailyBars(symbols: string[], start: string, end: string): Promise<Record<string, DailyBar[]>> {
    const out: Record<string, DailyBar[]> = {};
    if (!symbols.length) return out;
    const safeEnd = new Date(Math.min(new Date(end).getTime(), Date.now() - 16 * 60_000)).toISOString();
    let token: string | undefined;
    let pages = 0;
    do {
      const q = `/v2/stocks/bars?symbols=${symbols.map(encodeURIComponent).join(",")}&timeframe=1Day&start=${start}&end=${safeEnd}&feed=sip&adjustment=split&limit=10000${token ? `&page_token=${token}` : ""}`;
      const j = await this.data(q);
      for (const [s, bars] of Object.entries<any[]>(j.bars ?? {})) (out[s] ??= []).push(...bars.map((b) => ({ t: b.t, o: b.o, h: b.h, l: b.l, c: b.c, v: b.v })));
      token = j.next_page_token ?? undefined;
    } while (token && ++pages < 10);
    return out;
  }
  async priceAt(symbol: string, iso: string): Promise<number | null> {
    const t = new Date(iso).getTime();
    const end = new Date(Math.min(t + 60_000, Date.now() - 16 * 60_000)).toISOString();
    const start = new Date(t - 3 * 24 * 3_600_000).toISOString();
    const j = await this.data(`/v2/stocks/bars?symbols=${symbol}&timeframe=1Min&start=${start}&end=${end}&feed=sip&limit=10000&sort=desc`);
    const bars: any[] = j.bars?.[symbol] ?? [];
    return bars.length ? bars[0].c : null;
  }
}
