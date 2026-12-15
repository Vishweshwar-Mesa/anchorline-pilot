import { timingSafeEqual } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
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
export async function GET(req: NextRequest, { params }: { params: Promise<{ job: string }> }) {
  if (!authorized(req)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { job } = await params;
  if (!JOBS[job]) return NextResponse.json({ error: "unknown job" }, { status: 404 });
  const t0 = Date.now();
  let last: any = null;
  try {
    for (let i = 0; i < 12 && Date.now() - t0 < 240_000; i++) {
      last = await runJob(job, buildContext());
      if (last.done !== false) break;
    }
    return NextResponse.json({ job, status: last?.status, done: last?.done, via: "vercel-cron" }, { status: last?.status === "failed" ? 500 : 200 });
  } catch (e: any) {
    const paper = e instanceof PaperUrlError;
    return NextResponse.json({ job, status: "failed", done: true, error: paper ? e.message : `job crashed: ${String(e?.message ?? e).slice(0, 200)}` }, { status: 500 });
  }
}
