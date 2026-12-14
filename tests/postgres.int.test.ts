// Integration test: the real migration + PostgresStore against real Postgres (PGlite, in-process WASM).
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { beforeAll, describe, expect, it } from "vitest";
import { PostgresStore } from "../lib/store/postgres";
import { UniqueViolation } from "../lib/store/types";

let store: PostgresStore;
beforeAll(async () => {
  const db = new PGlite();
  await db.exec(readFileSync("db/migrations/0001_init.sql", "utf8").replace("create extension if not exists pgcrypto;", ""));
  store = new PostgresStore({ query: (sql, params) => db.query(sql, params as any[]) as any });
}, 60_000);

describe("postgres store + migration", () => {
  it("seeds sources and event types", async () => {
    expect((await store.select("sources")).map((s) => s.id).sort()).toEqual(["alpaca_news", "finnhub", "rss_prnewswire", "sec_edgar_8k"]);
    expect(Number((await store.select("sources", { eq: { id: "sec_edgar_8k" } }))[0].trust)).toBe(0.8);
  });
  it("insertIgnore is idempotent on unique keys; insert raises UniqueViolation", async () => {
    const row = { source_id: "finnhub", external_id: "x1", url: "https://e.com", headline: "h", published_at: "2026-12-15T11:00:00Z", tickers: ["ACME"], content_hash: "abc" };
    expect(await store.insertIgnore("news_items", row, "source_id,external_id")).toHaveLength(1);
    expect(await store.insertIgnore("news_items", row, "source_id,external_id")).toHaveLength(0);
    await expect(store.insert("news_items", row)).rejects.toBeInstanceOf(UniqueViolation);
  });
  it("jsonb, arrays, dates and IN lists round-trip", async () => {
    const [n] = await store.select("news_items", { eq: { external_id: "x1" } });
    expect(n.tickers).toEqual(["ACME"]);
    const [c] = await store.insert("candidates", { news_item_id: n.id, ticker: "ACME", trade_date: "2026-12-15", source_id: "finnhub", analysis: { a: 1, thesis: ["x"] }, score: 0.6123 });
    expect(c.trade_date).toBe("2026-12-15");
    expect(c.analysis.thesis).toEqual(["x"]);
    expect(Number(c.score)).toBeCloseTo(0.6123, 4);
    expect(await store.select("candidates", { in: { col: "id", values: [c.id] } })).toHaveLength(1);
    expect(await store.select("candidates", { gte: { trade_date: "2026-12-15" }, lte: { trade_date: "2026-12-15" } })).toHaveLength(1);
  });
  it("state get/set handles strings and objects; upsert updates", async () => {
    await store.setState("k1", "2026-12-15T13:15:00Z");
    expect(await store.getState("k1")).toBe("2026-12-15T13:15:00Z");
    await store.setState("k2", { a: [1, 2] });
    await store.setState("k2", { a: [3] });
    expect(await store.getState("k2")).toEqual({ a: [3] });
  });
  it("trade evidence constraint and enum statuses are enforced by the database", async () => {
    const base = { ticker: "ACME", reason: "", headline: "h", source_id: "finnhub", source_url: "https://e.com", news_published_at: "2026-12-15T11:00:00Z", score: 0.6, trust_used: 0.5, gate_result: {}, config_version: 1, entry_date: "2026-12-15", planned_exit_date: "2026-12-17", planned_exit_mode: "open", target_qty: 1 };
    await expect(store.insert("trades", base)).rejects.toThrow(/trade_has_evidence/);
    const [t] = await store.insert("trades", { ...base, reason: "because" });
    expect(t.status).toBe("planned");
    expect(t.learned).toBe(false);
    await expect(store.update("trades", { id: t.id }, { status: "bought" })).rejects.toThrow();
    await store.update("trades", { id: t.id }, { status: "entry_submitted" });
    expect((await store.select("trades", { eq: { status: "entry_submitted" } }))).toHaveLength(1);
  });
  it("order by + limit, remove", async () => {
    await store.insert("events", [{ step: "a" }, { step: "b" }]);
    expect((await store.select("events", { order: { col: "id", asc: false }, limit: 1 }))[0].step).toBe("b");
    await store.remove("events", { step: "a" });
    expect(await store.select("events")).toHaveLength(1);
  });
  it("upsert on composite key", async () => {
    await store.upsert("equity_snapshots", { trade_date: "2026-12-15", label: "settle", equity: 100000, cash: 90000 }, "trade_date,label");
    await store.upsert("equity_snapshots", { trade_date: "2026-12-15", label: "settle", equity: 101000, cash: 90000 }, "trade_date,label");
    const rows = await store.select("equity_snapshots");
    expect(rows).toHaveLength(1);
    expect(Number(rows[0].equity)).toBe(101000);
  });
});
