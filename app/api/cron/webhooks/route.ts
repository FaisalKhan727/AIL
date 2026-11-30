import { timingSafeEqual } from "crypto";
import { NextResponse } from "next/server";
import { deliverDue } from "@/lib/server/webhooks";

// Every minute: send webhook deliveries that are due (new ones the immediate
// attempt missed, and retries after a failure). Authenticated with CRON_SECRET.
export async function GET(req: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret) return NextResponse.json({ error: "CRON_SECRET not set" }, { status: 503 });
  const given = Buffer.from(req.headers.get("authorization") ?? "");
  const want = Buffer.from(`Bearer ${secret}`);
  if (given.length !== want.length || !timingSafeEqual(given, want)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const attempted = await deliverDue({ limit: 200 });
  return NextResponse.json({ attempted });
}
