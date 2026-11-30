import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { dbLatency } from "@/lib/health";

export const dynamic = "force-dynamic";

// Readiness for load balancers and container orchestrators: 200 once this
// instance can reach the database and the schema it needs is in place
// (migrations applied), 503 otherwise. Says nothing else.
export async function GET() {
  const db = await dbLatency(2000);
  if (!db.up) return NextResponse.json({ ready: false, reason: "database" }, { status: 503, headers: { "cache-control": "no-store" } });
  try {
    await prisma.$queryRaw`SELECT 1 FROM "Job" LIMIT 1`;
  } catch {
    return NextResponse.json({ ready: false, reason: "migrations" }, { status: 503, headers: { "cache-control": "no-store" } });
  }
  return NextResponse.json({ ready: true, dbMs: db.ms }, { headers: { "cache-control": "no-store" } });
}
