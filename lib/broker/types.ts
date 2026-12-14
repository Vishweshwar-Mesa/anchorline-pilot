export interface Account {
  equity: number;
  last_equity: number; // equity at previous close
  cash: number;
  status: string;
}

export interface Position {
  symbol: string;
  qty: number;
  market_value: number;
  avg_entry_price: number;
  current_price: number;
}

export interface BrokerOrder {
  id: string;
  client_order_id: string;
  symbol: string;
  side: "buy" | "sell";
  qty: number;
  type: string;
  time_in_force: string;
  order_class?: string;
  status: string; // new | accepted | filled | partially_filled | canceled | expired | rejected | pending_cancel | held ...
  filled_qty: number;
  filled_avg_price: number | null;
  filled_at: string | null;
  submitted_at?: string;
  limit_price?: number | null;
  stop_price?: number | null;
  legs?: BrokerOrder[];
}

export interface OrderRequest {
  symbol: string;
  qty: number;
  side: "buy" | "sell";
  type: "market" | "limit";
  time_in_force: "opg" | "cls" | "day" | "gtc";
  client_order_id: string;
  order_class?: "oco";
  limit_price?: number;
  take_profit?: { limit_price: number };
  stop_loss?: { stop_price: number };
}

export interface Asset {
  symbol: string;
  name: string;
  exchange: string;
  class: string;
  status: string;
  tradable: boolean;
}

export interface Snapshot {
  latestPrice: number | null;
  latestTradeAt: string | null;
  prevClose: number | null;
}

export interface DailyBar {
  t: string;
  o: number;
  h: number;
  l: number;
  c: number;
  v: number;
}

export interface Broker {
  readonly name: string;
  account(): Promise<Account>;
  positions(): Promise<Position[]>;
  openOrders(): Promise<BrokerOrder[]>;
  orderByClientId(clientOrderId: string): Promise<BrokerOrder | null>;
  submitOrder(req: OrderRequest): Promise<BrokerOrder>;
  cancelOrder(id: string): Promise<void>;
  calendar(start: string, end: string): Promise<string[]>;
  asset(symbol: string): Promise<Asset | null>;
  /** All active US equity assets (one call; cached daily by the caller). */
  assets(): Promise<Asset[]>;
  snapshots(symbols: string[]): Promise<Record<string, Snapshot>>;
  dailyBars(symbols: string[], start: string, end: string): Promise<Record<string, DailyBar[]>>;
  /** Price of a symbol at or just before an instant, from minute bars (for SPY benchmark). */
  priceAt(symbol: string, iso: string): Promise<number | null>;
}

export const TERMINAL_STATUSES = new Set(["filled", "canceled", "expired", "rejected", "replaced", "done_for_day", "stopped", "suspended"]);
export const DEAD_STATUSES = new Set(["canceled", "expired", "rejected"]);
