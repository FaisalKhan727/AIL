import { NextResponse } from "next/server";
import { verifySignature, type StripeEventLike } from "@/lib/stripe";
import { handleStripeEvent } from "@/lib/server/subscription";

// Stripe webhook (public; authenticated by the Stripe-Signature HMAC with
// STRIPE_WEBHOOK_SECRET, within a 5-minute tolerance). Each event id is
// applied once, so Stripe's retries and replays are harmless.
export async function POST(req: Request) {
  const secret = process.env.STRIPE_WEBHOOK_SECRET;
  if (!secret) return NextResponse.json({ error: "STRIPE_WEBHOOK_SECRET not set" }, { status: 503 });
  const raw = await req.text();
  if (raw.length > 1_000_000) return NextResponse.json({ error: "payload too large" }, { status: 413 });
  const check = verifySignature(raw, req.headers.get("stripe-signature"), secret);
  if (!check.ok) return NextResponse.json({ error: check.reason }, { status: 400 });
  let event: StripeEventLike;
  try {
    event = JSON.parse(raw);
  } catch {
    return NextResponse.json({ error: "invalid JSON" }, { status: 400 });
  }
  if (!event?.id || typeof event.type !== "string" || !event.data?.object) return NextResponse.json({ error: "not an event" }, { status: 400 });
  try {
    const result = await handleStripeEvent(event);
    return NextResponse.json({ received: true, result });
  } catch (e) {
    console.error("[billing] webhook failed", event.type, event.id, e);
    return NextResponse.json({ error: "processing failed" }, { status: 500 });
  }
}
