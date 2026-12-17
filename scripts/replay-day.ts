/**
 * Dry-run replay of a full pilot day against fixtures. No network, no real broker, no real mail.
 * Uses the eval harness (mock broker, mock LLM, mock mailer, in-memory store; EVAL_STORE=pglite for real Postgres).
 *
 *   npm run replay
 *
 * Sequence (times in UTC, 15 Dec 2026): decide 13:15 -> report 14:02 -> open fills 14:30 ->
 * after-open 15:03 -> price falls to the stop -> settle 21:31. Prints each job result and the evening email.
 */
import { decideJob } from "../lib/jobs/decide";
import { afterOpenJob, settleJob } from "../lib/jobs/lifecycle";
import { reportJob } from "../lib/jobs/report";
import { KARTHIK, makeWorld, news } from "../evals/harness";

async function main() {
  const w = await makeWorld({
    analyst: { ACME: {}, BETA: { materiality: 0.3 } },
    items: [news({ id: "r1", ticker: "ACME" }), news({ id: "r2", ticker: "BETA" })],
  });
  const step = async (label: string, at: string, fn: () => Promise<any>) => {
    w.clock.set(at);
    let r = await fn();
    while (r && r.done === false) r = await fn(); // chunked jobs, as the workflow loops them
    console.log(`\n== ${label} @ ${at}: ${r?.status}`, JSON.stringify(r?.summary ?? {}));
  };

  await step("decide", "2026-12-15T13:15:00Z", () => decideJob(w.ctx));
  await step("report", "2026-12-15T14:02:00Z", () => reportJob(w.ctx));
  w.broker.fillMarketOrders("2026-12-15T14:30:00Z");
  await step("after-open", "2026-12-15T15:03:00Z", () => afterOpenJob(w.ctx));
  w.broker.movePrice("ACME", 47, "2026-12-15T18:00:00Z");
  await step("settle", "2026-12-15T21:31:00Z", () => settleJob(w.ctx));

  const trades = await w.store.select("trades");
  console.log("\n== trades");
  for (const t of trades) console.log(`  ${t.ticker} ${t.status} qty=${t.qty} exit=${t.exit_reason ?? "-"} pnl=${t.pnl_usd ?? "-"}`);
  const cands = await w.store.select("candidates");
  console.log("\n== candidates");
  for (const c of cands) console.log(`  ${c.ticker} ${c.status} ${c.reject_reason ?? ""}`);
  console.log("\n== evening email (as sent to the mock mailer)");
  for (const m of w.mailer.sent) console.log(`To: ${m.to}\nSubject: ${m.subject}\n\n${m.text}\n`);

  // End-to-end assertions (CI runs this): the whole day must have happened, from news to learning.
  const fail: string[] = [];
  if (!trades.some((t) => t.ticker === "ACME" && t.status === "closed" && t.exit_reason === "stop")) fail.push("ACME was not bought and closed by its stop");
  if (!cands.some((c) => c.ticker === "BETA" && c.status === "rejected")) fail.push("BETA (weak news) was not rejected");
  if (w.mailer.sent.length < 1 || w.mailer.sent.some((m) => m.to !== KARTHIK)) fail.push("evening report not sent, or sent to someone other than Karthik");
  const src = (await w.store.select("sources", { eq: { id: "sec_edgar_8k" } }))[0];
  if (!(Number(src.trust) < 0.8)) fail.push("source trust did not learn from the loss");
  if (w.broker.submitted.some((o) => o.symbol === "BETA")) fail.push("an order was sent for a rejected candidate");
  if (fail.length) {
    console.error("\nREPLAY FAILED:\n  " + fail.join("\n  "));
    process.exit(1);
  }
  console.log("\nREPLAY PASSED: news -> decide -> report -> fill -> stop exit -> trust update.");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
