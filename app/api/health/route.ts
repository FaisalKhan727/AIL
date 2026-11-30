import { timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { healthReport } from "@/lib/health";

export const dynamic = "force-dynamic";

// Health for uptime monitors: database latency, background job queue
// (queued, running, failed in the last day, oldest wait) and when each
// scheduled task last ran. 200 when the database answers ("ok", or
// "degraded" with the problems listed), 503 when it doesn't. Error text from
// failed tasks is only included with the CRON_SECRET bearer token.
// Load balancers should use /api/health/ready.
export async function GET(req: Request) {
  const secret = process.env.CRON_SECRET;
  const given = Buffer.from(req.headers.get("authorization") ?? "");
  const want = Buffer.from(`Bearer ${secret ?? ""}`);
  const detail = Boolean(secret) && given.length === want.length && timingSafeEqual(given, want);
  const report = await healthReport(new Date(), { detail });
  return NextResponse.json(report, { status: report.ok ? 200 : 503, headers: { "cache-control": "no-store" } });
}
