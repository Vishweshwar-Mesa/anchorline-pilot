import { randomUUID } from "node:crypto";
import { Row, SelectOpts, Store, UniqueViolation } from "./types";

/** Unique keys mirrored from db/migrations/0001_init.sql so evals catch the same conflicts. */
const UNIQUE: Record<string, string[][]> = {
  sources: [["id"]],
  event_type_stats: [["event_type"]],
  news_items: [["id"], ["source_id", "external_id"]],
  ticker_stats: [["ticker", "trade_date"]],
  candidates: [["id"], ["news_item_id", "ticker", "trade_date"]],
  trades: [["id"], ["candidate_id"]],
  orders: [["id"], ["client_order_id"]],
  fills: [["id"], ["order_id"]],
  equity_snapshots: [["trade_date", "label"]],
  config_versions: [["version"]],
  format_contracts: [["version"]],
  emails: [["id"], ["message_id"]],
  outbound_emails: [["id"], ["dedupe_key"]],
  job_runs: [["id"], ["run_key"]],
  state: [["key"]],
};
/** Column defaults mirrored from the migration (Postgres applies these; the memory store must too). */
const DEFAULTS: Record<string, Record<string, unknown>> = {
  trades: { learned: false, needs_oco: false, dry_run: false, status: "planned" },
  candidates: { injection: false, ticker_evidence: false, is_held: false, status: "new" },
  emails: { verified: false, ack_sent: false },
  sources: { n: 0, wins: 0, enabled: true },
  event_type_stats: { n: 0, wins: 0 },
  events: { level: "info" },
};
const UUID_TABLES = new Set(["news_items", "candidates", "trades", "orders", "fills", "emails", "outbound_emails", "job_runs"]);

export class MemoryStore implements Store {
  tables: Record<string, Row[]> = {};
  private seq = 0;

  private t(name: string) {
    return (this.tables[name] ??= []);
  }
  private conflict(table: string, row: Row): Row | undefined {
    for (const key of UNIQUE[table] ?? []) {
      if (key.some((k) => row[k] === undefined || row[k] === null)) continue;
      const hit = this.t(table).find((r) => key.every((k) => JSON.stringify(r[k]) === JSON.stringify(row[k])));
      if (hit) return hit;
    }
    return undefined;
  }
  private prep(table: string, row: Row): Row {
    const r = { ...(DEFAULTS[table] ?? {}), ...row };
    if (UUID_TABLES.has(table) && !r.id) r.id = randomUUID();
    if (!UUID_TABLES.has(table) && r.id === undefined && !UNIQUE[table]) r.id = ++this.seq;
    if (r.created_at === undefined) r.created_at = new Date().toISOString();
    return r;
  }
  async insert(table: string, rows: Row | Row[]) {
    const out: Row[] = [];
    for (const row of Array.isArray(rows) ? rows : [rows]) {
      const r = this.prep(table, row);
      if (this.conflict(table, r)) throw new UniqueViolation(`duplicate key in ${table}`);
      this.t(table).push(r);
      out.push({ ...r });
    }
    return out;
  }
  async insertIgnore(table: string, rows: Row | Row[], _onConflict: string) {
    const out: Row[] = [];
    for (const row of Array.isArray(rows) ? rows : [rows]) {
      const r = this.prep(table, row);
      if (this.conflict(table, r)) continue;
      this.t(table).push(r);
      out.push({ ...r });
    }
    return out;
  }
  async upsert(table: string, rows: Row | Row[], onConflict: string) {
    const keys = onConflict.split(",").map((s) => s.trim());
    const out: Row[] = [];
    for (const row of Array.isArray(rows) ? rows : [rows]) {
      const hit = this.t(table).find((r) => keys.every((k) => JSON.stringify(r[k]) === JSON.stringify(row[k])));
      if (hit) {
        Object.assign(hit, row);
        out.push({ ...hit });
      } else out.push(...(await this.insert(table, row)));
    }
    return out;
  }
  private match(r: Row, m: Row) {
    return Object.entries(m).every(([k, v]) => JSON.stringify(r[k]) === JSON.stringify(v));
  }
  async update(table: string, match: Row, patch: Row) {
    const hits = this.t(table).filter((r) => this.match(r, match));
    hits.forEach((h) => Object.assign(h, patch));
    return hits.map((h) => ({ ...h }));
  }
  async select(table: string, o: SelectOpts = {}) {
    let rows = this.t(table).filter((r) => (o.eq ? this.match(r, o.eq) : true));
    if (o.in) rows = rows.filter((r) => o.in!.values.includes(r[o.in!.col]));
    if (o.gte) rows = rows.filter((r) => Object.entries(o.gte!).every(([k, v]) => r[k] >= (v as any)));
    if (o.lte) rows = rows.filter((r) => Object.entries(o.lte!).every(([k, v]) => r[k] <= (v as any)));
    if (o.order) {
      const { col, asc = true } = o.order;
      rows = [...rows].sort((a, b) => (a[col] < b[col] ? -1 : a[col] > b[col] ? 1 : 0) * (asc ? 1 : -1));
    }
    if (o.limit) rows = rows.slice(0, o.limit);
    return rows.map((r) => ({ ...r }));
  }
  async remove(table: string, match: Row) {
    this.tables[table] = this.t(table).filter((r) => !this.match(r, match));
  }
  async getState<T>(key: string) {
    return this.t("state").find((r) => r.key === key)?.value as T | undefined;
  }
  async setState(key: string, value: unknown) {
    await this.upsert("state", { key, value }, "key");
  }
}
