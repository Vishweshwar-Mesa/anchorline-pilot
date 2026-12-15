import { NextResponse } from "next/server";
import { loadHealth } from "@/lib/dashboard/data";

export const dynamic = "force-dynamic";

/** Public job freshness. No secrets, no portfolio internals beyond what the dashboard already shows. */
export async function GET() {
  const h = await loadHealth();
  return NextResponse.json(h, { status: h.ok ? 200 : 503, headers: { "Cache-Control": "public, s-maxage=20, stale-while-revalidate=40" } });
}
