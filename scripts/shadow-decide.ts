/**
 * Shadow run: the full morning pipeline against REAL services, with nothing real changed.
 *
 *   npm run shadow
 *
 * Real: news feeds (EDGAR, Alpaca News, Finnhub, PR Newswire), Alpaca paper market data and account (read only),
 * LLM (Anthropic, Gemini backup), risk gate, sizing, report composer.
 * Swapped: database -> throwaway in-memory Postgres (PGlite) with the real migration, so production run keys,
 * spend and history are untouched; DRY_RUN forced on, so no order is sent; mailer -> mock, so no email is sent.
 * Prints the decide summary, every candidate outcome, the would-be orders and the evening report text.
 * Costs a little real LLM money (logged in the throwaway DB, not counted against production's daily kill).
 */
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { readEnv } from "../lib/config";
import { MockMailer } from "../lib/email/transport";
import { decideJob } from "../lib/jobs/decide";
import { reportJob } from "../lib/jobs/report";
import { buildContext } from "../lib/jobs/runtime";
import { PostgresStore } from "../lib/store/postgres";

async function main() {
  const env = { ...process.env, DRY_RUN: "true", SEND_EMAIL_IN_DRY_RUN: "true" };
  const db = new PGlite();
  await db.exec(readFileSync("db/migrations/0001_init.sql", "utf8").replace("create extension if not exists pgcrypto;", ""));
  const store = new PostgresStore({ query: (sql, params) => db.query(sql, params as any[], { parsers: { 1700: (v: string) => parseFloat(v), 1082: (v: string) => v } }) as any });
  const mailer = new MockMailer();
  // SHADOW_AT (ISO time) runs the morning as if it were that moment (e.g. 08:15 ET), so it can be tested during market hours.
  const at = process.env.SHADOW_AT ? Date.parse(process.env.SHADOW_AT) : NaN;
  const started = Date.now();
  const now = Number.isFinite(at) ? () => new Date(at + (Date.now() - started)) : () => new Date();
  const ctx = { ...buildContext(env), store, mailer, mailerError: undefined, env: readEnv(env as any), now };
  if (!ctx.env.DRY_RUN) throw new Error("refusing: shadow run must be dry");

  console.log("setup:", JSON.stringify({ broker: !!ctx.broker, brokerError: ctx.brokerError, llm: !!ctx.llm, fetchers: ctx.fetchers.length, fetcherErrors: ctx.fetcherErrors }));
  const acct = await ctx.broker!.account();
  console.log("alpaca paper account:", JSON.stringify({ status: acct.status, equity: acct.equity, cash: acct.cash }));

  const t0 = Date.now();
  let r: any;
  for (let i = 1; i <= 15; i++) {
    r = await decideJob(ctx as any);
    console.log(`decide call ${i}: status=${r.status} done=${r.done} phase=${r.summary?.phase ?? "-"}${r.error ? " error=" + r.error : ""}`);
    if (r.done !== false) break;
  }
  console.log(`decide took ${((Date.now() - t0) / 1000).toFixed(0)} s`);
  const s = r.summary ?? {};
  console.log("\n== feeds", JSON.stringify(s.feeds));
  console.log("== candidates", JSON.stringify(s.candidates));
  console.log("== triage", JSON.stringify(s.triage));
  console.log("== thesis", JSON.stringify(s.thesis));
  console.log("== entries", JSON.stringify({ placed: s.entries?.placed, rejected: s.entries?.rejected, considered: s.entries?.considered, kill: s.entries?.kill?.reasons, pace: s.entries?.pace?.note }));

  const cands = await store.select("candidates");
  const byReason = new Map<string, number>();
  for (const c of cands) if (c.status === "rejected") {
    const k = String(c.reject_reason ?? "?").split(":")[0];
    byReason.set(k, (byReason.get(k) ?? 0) + 1);
  }
  console.log("\n== candidate outcomes:", JSON.stringify(Object.fromEntries(cands.reduce((m: Map<string, number>, c: any) => m.set(c.status, (m.get(c.status) ?? 0) + 1), new Map()))));
  console.log("== top rejection reasons:", JSON.stringify([...byReason.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10)));
  const trades = await store.select("trades");
  console.log(`\n== would-be trades (${trades.length}):`);
  for (const t of trades) console.log(`  ${t.ticker} qty ${t.qty} score ${Number(t.score).toFixed(3)} | ${String(t.reason ?? "").split("\n")[0].slice(0, 150)}`);
  const orders = await store.select("orders");
  console.log(`== order rows: ${orders.length} (statuses: ${[...new Set(orders.map((o: any) => o.status))].join(", ") || "none"})`);

  const calls = await store.select("llm_calls");
  const cost = calls.reduce((a: number, c: any) => a + Number(c.cost_usd), 0);
  const byModel = calls.reduce((m: any, c: any) => ((m[c.model] = (m[c.model] ?? 0) + 1), m), {});
  console.log(`\n== LLM: ${calls.length} calls, $${cost.toFixed(4)}, by model ${JSON.stringify(byModel)}, failures ${calls.filter((c: any) => !c.ok).length}, backup used ${calls.filter((c: any) => /backup used/.test(c.error ?? "")).length}`);

  const rep = await reportJob(ctx as any);
  console.log(`\n== report job: ${rep.status} ${JSON.stringify(rep.summary)}`);
  const m = mailer.sent[0];
  if (m) console.log(`\nTo: ${m.to}\nSubject: ${m.subject}\n\n${m.text}`);
  else console.log("no report composed");
}

main().catch((e) => {
  console.error("SHADOW RUN FAILED:", e?.message ?? e);
  process.exit(1);
});
