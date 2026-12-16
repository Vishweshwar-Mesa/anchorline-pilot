import { Pool, types } from "pg";

// DATE stays "YYYY-MM-DD" (no timezone shift); NUMERIC becomes a JS number
types.setTypeParser(1082, (v: string) => v);
types.setTypeParser(1700, (v: string) => (v === null ? null : parseFloat(v)) as any);
import { Row, SelectOpts, Store, UniqueViolation } from "./types";

/**
 * Server-only Postgres store (Neon serverless Postgres, pooled connection string in DATABASE_URL).
 * Table and column names come from code, never from user input; they are still checked against a strict pattern.
 * All values are bound parameters.
 */
const IDENT = /^[a-z_][a-z0-9_]*$/;
const id = (s: string) => {
  if (!IDENT.test(s)) throw new Error(`bad identifier ${s}`);
  return `"${s}"`;
};
const JSON_COLS = new Set(["raw", "analysis", "gate", "gate_result", "config", "patch", "before", "contract", "parsed", "validation", "summary", "value"]);

let pool: Pool | null = null;

/** Errors raised before a query is sent: connecting timed out, was refused, or the host could not be resolved. */
export function isConnectFailure(e: any): boolean {
  const msg = String(e?.message ?? "");
  return ["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "ETIMEDOUT"].includes(e?.code) || /timeout exceeded when trying to connect|Connection terminated due to connection timeout|connect ETIMEDOUT/i.test(msg);
}

export class PostgresStore implements Store {
  constructor(private db: { query(sql: string, params?: unknown[]): Promise<{ rows: any[] }> }) {}

  static fromEnv(env: NodeJS.ProcessEnv = process.env): PostgresStore {
    const url = env.DATABASE_URL;
    if (!url) throw new Error("DATABASE_URL not set");
    pool ??= new Pool({ connectionString: url, max: 3, idleTimeoutMillis: 10_000, connectionTimeoutMillis: 10_000, ssl: /sslmode=disable/.test(url) ? undefined : { rejectUnauthorized: true } });
    return new PostgresStore(pool);
  }

  private val(col: string, v: unknown) {
    if (v === undefined) return null;
    if (JSON_COLS.has(col) && v !== null && typeof v === "object") return JSON.stringify(v);
    if (col === "value" && v !== null) return JSON.stringify(v); // state.value is jsonb, may be a string
    return v;
  }
  private async q(sql: string, params: unknown[]): Promise<Row[]> {
    // Retry ONLY when the connection could not be made (the query never reached the database), e.g. Neon waking from
    // sleep. A failure after the query was sent is never retried: an insert might have committed, and a retry could duplicate it.
    for (let attempt = 1; ; attempt++) {
      try {
        const r = await this.db.query(sql, params);
        return r.rows.map(normalize);
      } catch (e: any) {
        if (e?.code === "23505") throw new UniqueViolation(e.message);
        if (attempt < 3 && isConnectFailure(e)) {
          await new Promise((res) => setTimeout(res, attempt * 1500));
          continue;
        }
        throw new Error(`db: ${e?.message ?? e}`);
      }
    }
  }
  private ins(table: string, rows: Row[], tail: string) {
    const cols = [...new Set(rows.flatMap((r) => Object.keys(r).filter((k) => r[k] !== undefined)))];
    const params: unknown[] = [];
    const values = rows.map((r) => `(${cols.map((c) => (r[c] === undefined ? "DEFAULT" : (params.push(this.val(c, r[c])), `$${params.length}`))).join(",")})`);
    return { sql: `insert into ${id(table)} (${cols.map(id).join(",")}) values ${values.join(",")} ${tail} returning *`, params, cols };
  }
  async insert(table: string, rows: Row | Row[]) {
    const list = Array.isArray(rows) ? rows : [rows];
    if (!list.length) return [];
    const { sql, params } = this.ins(table, list, "");
    return this.q(sql, params);
  }
  async insertIgnore(table: string, rows: Row | Row[], onConflict: string) {
    const list = Array.isArray(rows) ? rows : [rows];
    if (!list.length) return [];
    const { sql, params } = this.ins(table, list, `on conflict (${onConflict.split(",").map((c) => id(c.trim())).join(",")}) do nothing`);
    return this.q(sql, params);
  }
  async upsert(table: string, rows: Row | Row[], onConflict: string) {
    const list = Array.isArray(rows) ? rows : [rows];
    if (!list.length) return [];
    const keys = onConflict.split(",").map((c) => c.trim());
    const out: Row[] = [];
    for (const r of list) {
      const { sql, params, cols } = this.ins(table, [r], "");
      const upd = cols.filter((c) => !keys.includes(c));
      const tail = upd.length ? `on conflict (${keys.map(id).join(",")}) do update set ${upd.map((c) => `${id(c)} = excluded.${id(c)}`).join(",")}` : `on conflict (${keys.map(id).join(",")}) do nothing`;
      out.push(...(await this.q(sql.replace(/ returning \*$/, ` ${tail} returning *`), params)));
    }
    return out;
  }
  private where(o: SelectOpts | { eq: Row }, params: unknown[]): string {
    const parts: string[] = [];
    const so = o as SelectOpts;
    for (const [k, v] of Object.entries(so.eq ?? {})) {
      if (v === null) parts.push(`${id(k)} is null`);
      else {
        params.push(v);
        parts.push(`${id(k)} = $${params.length}`);
      }
    }
    if (so.in) {
      // Bound as JSON text so it works the same on every driver (node-postgres, PGlite) and for enum columns.
      params.push(JSON.stringify(so.in.values.map((v) => String(v))));
      parts.push(`${id(so.in.col)}::text in (select jsonb_array_elements_text($${params.length}::jsonb))`);
    }
    for (const [k, v] of Object.entries(so.gte ?? {})) {
      params.push(v);
      parts.push(`${id(k)} >= $${params.length}`);
    }
    for (const [k, v] of Object.entries(so.lte ?? {})) {
      params.push(v);
      parts.push(`${id(k)} <= $${params.length}`);
    }
    return parts.length ? `where ${parts.join(" and ")}` : "";
  }
  async update(table: string, match: Row, patch: Row) {
    const params: unknown[] = [];
    const sets = Object.entries(patch)
      .filter(([, v]) => v !== undefined)
      .map(([k, v]) => {
        params.push(this.val(k, v));
        return `${id(k)} = $${params.length}`;
      });
    if (!sets.length) return [];
    return this.q(`update ${id(table)} set ${sets.join(",")} ${this.where({ eq: match }, params)} returning *`, params);
  }
  async select(table: string, o: SelectOpts = {}) {
    if (o.in && o.in.values.length === 0) return [];
    const params: unknown[] = [];
    const order = o.order ? `order by ${id(o.order.col)} ${o.order.asc === false ? "desc" : "asc"}` : "";
    params.push(o.limit ?? 100_000); // spend and cap checks sum whole days: a low default would undercount them
    const limitIdx = params.length;
    const where = this.where(o, params);
    return this.q(`select * from ${id(table)} ${where} ${order} limit $${limitIdx}`, params);
  }
  async remove(table: string, match: Row) {
    const params: unknown[] = [];
    await this.q(`delete from ${id(table)} ${this.where({ eq: match }, params)} returning 1`, params);
  }
  async getState<T>(key: string) {
    const rows = await this.select("state", { eq: { key } });
    return rows[0]?.value as T | undefined;
  }
  async setState(key: string, value: unknown) {
    await this.upsert("state", { key, value, updated_at: new Date().toISOString() }, "key");
  }
}

const DATE_COLS = new Set(["trade_date", "entry_date", "planned_exit_date", "cost_date"]);

/** Make pg rows look like the JSON the rest of the code expects: dates -> ISO / YYYY-MM-DD, numerics -> numbers. */
function normalize(r: Row): Row {
  const o: Row = {};
  for (const [k, v] of Object.entries(r)) {
    if (v instanceof Date) o[k] = DATE_COLS.has(k) ? v.toISOString().slice(0, 10) : v.toISOString();
    else o[k] = v;
  }
  return o;
}
