import { contentHash } from "../news/prefilter";
import { enrichEdgar } from "../news/sources";
import { FetchOutcome, RawNews } from "../news/types";
import { JobContext, JobResult, loadCalendar, logEvent, markSkipped, runOnce, tradeDate } from "./context";

/**
 * Fetch every enabled source since its own cursor and store raw items (idempotent: unique source_id+external_id).
 * An unreadable or empty feed is RECORDED (sources.last_fetch_status) and reported, never hidden.
 */
export async function ingestOnce(ctx: JobContext, job: string): Promise<FetchOutcome[]> {
  const now = ctx.now();
  const outcomes: FetchOutcome[] = [];
  const sources = await ctx.store.select("sources");
  for (const err of ctx.fetcherErrors) {
    outcomes.push({ source_id: err.source_id, status: "skipped", count: 0, note: err.error, items: [] });
    await ctx.store.update("sources", { id: err.source_id }, { last_fetch_status: "skipped", last_fetch_at: now.toISOString(), last_fetch_note: err.error });
  }
  await Promise.all(
    ctx.fetchers.map(async (f) => {
      const src = sources.find((s) => s.id === f.id);
      if (src && src.enabled === false) {
        outcomes.push({ source_id: f.id, status: "skipped", count: 0, note: "source disabled", items: [] });
        return;
      }
      const cursorKey = `ingest_cursor:${f.id}`;
      const cursor = await ctx.store.getState<string>(cursorKey);
      const since = cursor ? new Date(new Date(cursor).getTime() - 10 * 60_000) : new Date(now.getTime() - 30 * 3_600_000);
      try {
        let items: RawNews[] = await f.fetch(since, now);
        if (f.id === "sec_edgar_8k" && ctx.secUserAgent) {
          // Read the filing itself (press-release exhibit or main document) so the analyst judges substance, not the item
          // heading: on 15 Dec, 182 filings were "unsure" from headings alone. SEC fair access is 10 requests/s: 3 filings
          // at a time (2 requests each) stays under it. Bounded to 90 filings and ~25 s so ingest fits a decide chunk.
          const ua = ctx.secUserAgent;
          const limit = Math.min(items.length, 90);
          const tEnd = Date.now() + 25_000;
          let next = 0;
          await Promise.all(
            Array.from({ length: 3 }, async () => {
              while (next < limit && Date.now() < tEnd) {
                const i = next++;
                items[i] = await enrichEdgar(items[i], ua);
              }
            }),
          );
        }
        let stored = 0;
        for (let i = 0; i < items.length; i += 200) {
          const chunk = items.slice(i, i + 200).map((it) => ({
            source_id: it.source_id,
            external_id: it.external_id,
            url: it.url,
            headline: it.headline.slice(0, 500),
            summary: it.summary.slice(0, 4000),
            body: it.body.slice(0, 8000),
            published_at: it.published_at,
            tickers: it.tickers,
            content_hash: contentHash(it.headline),
            raw: it.raw ?? null,
          }));
          stored += (await ctx.store.insertIgnore("news_items", chunk, "source_id,external_id")).length;
        }
        const status = items.length ? "ok" : "empty";
        await ctx.store.setState(cursorKey, now.toISOString());
        await ctx.store.update("sources", { id: f.id }, { last_fetch_status: status, last_fetch_at: now.toISOString(), last_fetch_note: `${items.length} fetched, ${stored} new` });
        outcomes.push({ source_id: f.id, status, count: items.length, note: `${stored} new`, items });
      } catch (e: any) {
        const note = String(e?.message ?? e).slice(0, 200);
        await ctx.store.update("sources", { id: f.id }, { last_fetch_status: "error", last_fetch_at: now.toISOString(), last_fetch_note: note });
        await logEvent(ctx, { job, step: "feed_error", level: "warn", input_summary: f.id, output: note });
        outcomes.push({ source_id: f.id, status: "error", count: 0, note, items: [] });
      }
    }),
  );
  await logEvent(ctx, { job, step: "ingest", output: outcomes.map((o) => `${o.source_id}: ${o.status} (${o.count}) ${o.note}`).join(" | ") });
  return outcomes;
}

export async function ingestJob(ctx: JobContext): Promise<JobResult> {
  const d = tradeDate(ctx);
  const cal = await loadCalendar(ctx);
  if (!cal.isTradingDay(d)) return markSkipped(ctx, "ingest", `ingest:${d}`, "not a US trading day");
  // ingest may run more than once a day (17:30 and again inside decide); key by hour
  const hour = ctx.now().toISOString().slice(0, 13);
  return runOnce(ctx, "ingest", `ingest:${hour}`, async () => {
    const out = await ingestOnce(ctx, "ingest");
    return { done: true, summary: { feeds: out.map(({ items, ...o }) => o) } };
  });
}
