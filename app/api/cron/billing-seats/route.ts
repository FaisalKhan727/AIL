import { timingSafeEqual } from "crypto";
import { NextResponse } from "next/server";
import { billingEnabled } from "@/lib/stripe";
import { syncAllSeats } from "@/lib/server/subscription";

// Daily: set each Stripe subscription's quantity to the company's active
// employees, when it changed. Stripe prorates the difference.
export async function GET(req: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret) return NextResponse.json({ error: "CRON_SECRET not set" }, { status: 503 });
  const given = Buffer.from(req.headers.get("authorization") ?? "");
  const want = Buffer.from(`Bearer ${secret}`);
  if (given.length !== want.length || !timingSafeEqual(given, want)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (!billingEnabled()) return NextResponse.json({ skipped: "STRIPE_SECRET_KEY not set" });
  return NextResponse.json(await syncAllSeats());
}
