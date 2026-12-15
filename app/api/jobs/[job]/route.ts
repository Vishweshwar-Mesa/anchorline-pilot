import { timingSafeEqual } from "node:crypto";
import { NextRequest, NextResponse, after } from "next/server";
import { PaperUrlError } from "@/lib/broker/alpaca";
import { buildContext, runJob, JOBS } from "@/lib/jobs/runtime";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300; // Vercel Hobby with Fluid compute allows 300 s; each job chunk is budgeted at 50 s

function authorized(req: NextRequest): boolean {
  const secret = process.env.CRON_SECRET ?? "";
  const got = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (secret.length < 16 || got.length !== secret.length) return false;
  return timingSafeEqual(Buffer.from(got), Buffer.from(secret));
}

export async function POST(req: NextRequest, { params }: { params: Promise<{ job: string }> }) {
  if (!authorized(req)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { job } = await params;
  if (!JOBS[job]) return NextResponse.json({ error: "unknown job" }, { status: 404 });
  try {
    const ctx = buildContext();
    const r = await runJob(job, ctx);
    return NextResponse.json(r, { status: r.status === "failed" ? 500 : 200 });
  } catch (e: any) {
    const paper = e instanceof PaperUrlError;
    // never echo secrets: messages here are our own, built without key values
    return NextResponse.json({ job, status: "failed", done: true, error: paper ? e.message : `job crashed: ${String(e?.message ?? e).slice(0, 200)}` }, { status: 500 });
  }
}

/**
 * Vercel Cron backup scheduler (vercel.json). Vercel calls GET with "Authorization: Bearer $CRON_SECRET".
 * Hobby crons fire once a day, anywhere in their hour, and make one request, so this loops the job's chunks
 * here (as the GitHub workflow does) until done or about 240 s. Jobs are idempotent, so overlapping with the
 * GitHub run is safe.
 */
/**
 * Chains for the once-a-day Vercel crons, so one firing finishes the morning without relying on GitHub:
 * decide pulls in Karthik's latest email first and sends the evening report as soon as decide is done
 * (Hobby fires anywhere in the hour, and the report cron alone could land after the 20:00 IST open).
 * The report cron is the backup: it finishes decide if needed, then reports. All jobs are idempotent.
 */
const CHAIN: Record<string, string[]> = { decide: ["mail-poll", "decide", "report"], report: ["decide", "report"] };
const START_CHUNK_BEFORE_MS = 150_000; // a chunk is ~50 s plus at most ~95 s for one slow call and its backup: stays under maxDuration 300 s
const MAX_HOPS = 6; // self-continuation limit per cron firing

export async function GET(req: NextRequest, { params }: { params: Promise<{ job: string }> }) {
  if (!authorized(req)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { job } = await params;
  if (!JOBS[job]) return NextResponse.json({ error: "unknown job" }, { status: 404 });
  const t0 = Date.now();
  const hop = Math.max(0, Math.min(MAX_HOPS, Number(req.nextUrl.searchParams.get("hop") ?? 0) || 0));
  const steps: { job: string; status?: string; done?: boolean }[] = [];
  try {
    for (const j of CHAIN[job] ?? [job]) {
      let last: any = null;
      for (let i = 0; i < 20 && Date.now() - t0 < START_CHUNK_BEFORE_MS; i++) {
        last = await runJob(j, buildContext());
        if (last.done !== false) break;
        if (last.summary?.reason === "another run is in progress") await new Promise((r) => setTimeout(r, 5_000));
        // decide continues straight away (it saves its phase); other jobs retry after a pause, e.g. an exit that failed once
        else if (j !== "decide") await new Promise((r) => setTimeout(r, 15_000));
      }
      steps.push({ job: j, status: last?.status, done: last?.done ?? false });
      // Never send the report on a decide that is still working: the next hop finishes decide first.
      // A decide that FAILED does not block the report, which then says so to Karthik.
      if (j === "decide" && last?.done === false && last?.status !== "failed") break;
    }
    // mail-poll failing (mailbox down) must not stop decide's self-continuation or mark the cron failed
    const failed = steps.some((x) => x.status === "failed" && x.job !== "mail-poll");
    const unfinished = steps.some((x) => x.done === false) || steps.length < (CHAIN[job] ?? [job]).length;
    // Hobby crons fire once a day: if the work is not finished, hand over to a fresh invocation of this same
    // endpoint (new 300 s limit). Jobs are idempotent and locked by run key, so an extra hop is harmless.
    if (unfinished && !failed && hop < MAX_HOPS) {
      const next = new URL(req.nextUrl.pathname, req.nextUrl.origin);
      next.searchParams.set("hop", String(hop + 1));
      const auth = req.headers.get("authorization") ?? "";
      after(async () => {
        await fetch(next, { headers: { authorization: auth }, signal: AbortSignal.timeout(5_000) }).catch(() => undefined);
      });
    }
    const mine = steps.find((x) => x.job === job);
    return NextResponse.json({ job, status: mine?.status, done: mine?.done, steps, hop, via: "vercel-cron" }, { status: failed ? 500 : 200 });
  } catch (e: any) {
    const paper = e instanceof PaperUrlError;
    return NextResponse.json({ job, status: "failed", done: true, steps, error: paper ? e.message : `job crashed: ${String(e?.message ?? e).slice(0, 200)}` }, { status: 500 });
  }
}
