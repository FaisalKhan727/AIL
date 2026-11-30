import { timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { queryStats } from "@/lib/prisma";

export const dynamic = "force-dynamic";

// Database query totals for this server process, for the load tests
// (scripts/loadtest/run.mjs reads them before and after each request).
// Off unless QUERY_STATS=1, and needs the CRON_SECRET bearer token.
export async function GET(req: Request) {
  const secret = process.env.CRON_SECRET;
  if (process.env.QUERY_STATS !== "1" || !secret) return NextResponse.json({ error: "not found" }, { status: 404 });
  const given = Buffer.from(req.headers.get("authorization") ?? "");
  const want = Buffer.from(`Bearer ${secret}`);
  if (given.length !== want.length || !timingSafeEqual(given, want)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  return NextResponse.json({ ...queryStats }, { headers: { "cache-control": "no-store" } });
}
