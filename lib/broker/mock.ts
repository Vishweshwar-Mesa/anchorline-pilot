import { Account, Asset, Broker, BrokerOrder, DailyBar, OrderRequest, Position, Snapshot } from "./types";

/**
 * Deterministic in-memory broker for tests, evals and the dry-run replay.
 * Enforces the same client_order_id uniqueness Alpaca does, so duplicate submissions fail the same way.
 */
export class MockBroker implements Broker {
  readonly name = "mock";
  cash: number;
  lastEquity: number;
  pos = new Map<string, { qty: number; avg: number }>();
  prices: Record<string, number> = {};
  prevClose: Record<string, number> = {};
  bars: Record<string, DailyBar[]> = {};
  assetMap: Record<string, Asset> = {};
  days: string[];
  orders: BrokerOrder[] = [];
  submitted: OrderRequest[] = [];
  failSubmit = false;
  private n = 0;

  constructor(opts: { cash?: number; days?: string[] } = {}) {
    this.cash = opts.cash ?? 100_000;
    this.lastEquity = this.cash;
    this.days = opts.days ?? ["2026-12-11", "2026-12-14", "2026-12-15", "2026-12-16", "2026-12-17", "2026-12-18", "2026-12-21"];
  }

  addStock(symbol: string, price: number, opts: Partial<Asset> & { adv?: number; prevClose?: number } = {}) {
    this.prices[symbol] = price;
    this.prevClose[symbol] = opts.prevClose ?? price;
    this.assetMap[symbol] = { symbol, name: opts.name ?? `${symbol} Inc. Common Stock`, exchange: opts.exchange ?? "NASDAQ", class: "us_equity", status: "active", tradable: opts.tradable ?? true };
    const vol = (opts.adv ?? 200_000_000) / price;
    this.bars[symbol] = Array.from({ length: 22 }, (_, i) => ({ t: new Date(Date.UTC(2026, 10, 10 + i, 5)).toISOString(), o: price, h: price, l: price, c: opts.prevClose ?? price, v: vol }));
  }

  equity() {
    let mv = 0;
    for (const [s, p] of this.pos) mv += p.qty * (this.prices[s] ?? p.avg);
    return this.cash + mv;
  }
  async account(): Promise<Account> {
    return { equity: this.equity(), last_equity: this.lastEquity, cash: this.cash, status: "ACTIVE" };
  }
  async positions(): Promise<Position[]> {
    return [...this.pos].filter(([, p]) => p.qty > 0).map(([symbol, p]) => ({ symbol, qty: p.qty, avg_entry_price: p.avg, current_price: this.prices[symbol], market_value: p.qty * this.prices[symbol] }));
  }
  async openOrders() {
    return this.orders.filter((o) => ["new", "accepted", "held"].includes(o.status));
  }
  async orderByClientId(cid: string) {
    return this.orders.find((o) => o.client_order_id === cid) ?? null;
  }
  async submitOrder(req: OrderRequest): Promise<BrokerOrder> {
    if (this.failSubmit) throw new Error("mock: broker unavailable");
    if (this.orders.some((o) => o.client_order_id === req.client_order_id)) throw new Error("mock 422: client_order_id must be unique");
    if (req.side === "sell") {
      const held = this.pos.get(req.symbol)?.qty ?? 0;
      const reserved = this.orders.filter((o) => o.symbol === req.symbol && o.side === "sell" && ["new", "accepted", "held"].includes(o.status) && o.order_class !== "leg").reduce((a, o) => a + o.qty, 0);
      if (req.qty > held - reserved) throw new Error("mock 403: insufficient qty available for order (held for orders)");
    }
    this.submitted.push(req);
    const id = `mock-${++this.n}`;
    // Mirror the paper account: auction orders (opg/cls) lapsed without a fill on 15 Dec 2026, so the pipeline must not use them.
    if (req.time_in_force === "opg" || req.time_in_force === "cls") throw new Error(`mock broker: ${req.time_in_force} auction orders are not used (paper account lapses them)`);
    const o: BrokerOrder = { id, client_order_id: req.client_order_id, symbol: req.symbol, side: req.side, qty: req.qty, type: req.type, time_in_force: req.time_in_force, order_class: req.order_class, status: "accepted", filled_qty: 0, filled_avg_price: null, filled_at: null, submitted_at: new Date().toISOString(), limit_price: req.take_profit?.limit_price ?? req.limit_price ?? null, stop_price: req.stop_loss?.stop_price ?? null };
    if (req.order_class === "oco") o.legs = [{ ...o, id: `${id}-stop`, client_order_id: `${req.client_order_id}-leg`, order_class: "leg", type: "stop", legs: undefined }];
    this.orders.push(o);
    return { ...o };
  }
  async cancelOrder(id: string) {
    const o = this.orders.find((x) => x.id === id);
    if (o && !["filled", "canceled"].includes(o.status)) {
      o.status = "canceled";
      o.legs?.forEach((l) => (l.status = "canceled"));
    }
  }
  /** Simulate the opening auction / any fill: fills all accepted market orders at current price. */
  fillMarketOrders(at = new Date().toISOString(), filter?: (o: BrokerOrder) => boolean) {
    for (const o of this.orders) {
      if (o.status !== "accepted" || o.type !== "market" || (filter && !filter(o))) continue;
      this.fill(o, this.prices[o.symbol], at);
    }
  }
  fill(o: BrokerOrder, price: number, at: string) {
    const p = this.pos.get(o.symbol) ?? { qty: 0, avg: 0 };
    if (o.side === "buy") {
      p.avg = (p.avg * p.qty + price * o.qty) / (p.qty + o.qty);
      p.qty += o.qty;
      this.cash -= price * o.qty;
    } else {
      p.qty -= o.qty;
      this.cash += price * o.qty;
    }
    this.pos.set(o.symbol, p);
    o.status = "filled";
    o.filled_qty = o.qty;
    o.filled_avg_price = price;
    o.filled_at = at;
  }
  /** Move a price and trigger any OCO leg that the move crosses. */
  movePrice(symbol: string, price: number, at = new Date().toISOString()) {
    this.prices[symbol] = price;
    for (const o of this.orders) {
      if (o.symbol !== symbol || o.order_class !== "oco" || o.status !== "accepted") continue;
      const leg = o.legs![0];
      if (o.limit_price != null && price >= o.limit_price) {
        this.fill(o, o.limit_price, at);
        leg.status = "canceled";
      } else if (leg.stop_price != null && price <= leg.stop_price) {
        this.fill(leg, price, at);
        o.status = "canceled";
        o.legs = [leg];
      }
    }
  }
  rejectOrder(cid: string) {
    const o = this.orders.find((x) => x.client_order_id === cid);
    if (o) o.status = "rejected";
  }
  async calendar(start: string, end: string) {
    return this.days.filter((d) => d >= start && d <= end);
  }
  async asset(symbol: string) {
    return this.assetMap[symbol] ?? null;
  }
  async assets() {
    return Object.values(this.assetMap);
  }
  async snapshots(symbols: string[]) {
    const out: Record<string, Snapshot> = {};
    for (const s of symbols) if (this.prices[s] != null) out[s] = { latestPrice: this.prices[s], latestTradeAt: new Date().toISOString(), prevClose: this.prevClose[s] };
    return out;
  }
  async dailyBars(symbols: string[]) {
    const out: Record<string, DailyBar[]> = {};
    for (const s of symbols) if (this.bars[s]) out[s] = this.bars[s];
    return out;
  }
  async priceAt(symbol: string) {
    return this.prices[symbol] ?? null;
  }
}
