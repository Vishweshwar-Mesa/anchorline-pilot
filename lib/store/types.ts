export type Row = Record<string, any>;

export interface SelectOpts {
  eq?: Row;
  in?: { col: string; values: unknown[] };
  gte?: Row;
  lte?: Row;
  order?: { col: string; asc?: boolean };
  limit?: number;
}

/** Thin storage interface. Postgres (Neon) in production, memory in tests/evals. */
export interface Store {
  insert(table: string, rows: Row | Row[]): Promise<Row[]>;
  /** Insert, but if a unique key conflicts do nothing and return []. Used for idempotence. */
  insertIgnore(table: string, rows: Row | Row[], onConflict: string): Promise<Row[]>;
  upsert(table: string, rows: Row | Row[], onConflict: string): Promise<Row[]>;
  update(table: string, match: Row, patch: Row): Promise<Row[]>;
  select(table: string, opts?: SelectOpts): Promise<Row[]>;
  remove(table: string, match: Row): Promise<void>;
  getState<T = unknown>(key: string): Promise<T | undefined>;
  setState(key: string, value: unknown): Promise<void>;
}

export class UniqueViolation extends Error {}
