import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { jsonError, requireOwner } from "@/lib/api";
import { StripeError, billingEnabled, stripe } from "@/lib/stripe";
import { forgetEntitlements } from "@/lib/server/subscription";

const schema = z.object({ cancel: z.boolean() });

// Cancel at the end of the paid period (cancel: true), or undo that (false).
export async function POST(req: Request) {
  const auth = await requireOwner();
  if ("error" in auth) return auth.error;
  if (!billingEnabled()) return jsonError("Billing isn't configured on this server.", 503);
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return jsonError("validation", 400);
  const sub = await prisma.subscription.findUnique({ where: { companyId: auth.companyId } });
  if (!sub?.stripeSubscriptionId || sub.status === "CANCELED") return jsonError("There's no active subscription to change.", 409);
  try {
    await stripe("POST", `/subscriptions/${encodeURIComponent(sub.stripeSubscriptionId)}`, { cancel_at_period_end: parsed.data.cancel });
    await prisma.subscription.update({ where: { id: sub.id }, data: { cancelAtPeriodEnd: parsed.data.cancel } });
    forgetEntitlements(auth.companyId);
    return NextResponse.json({ ok: true, cancelAtPeriodEnd: parsed.data.cancel });
  } catch (e) {
    console.error("[billing] cancel", e);
    return jsonError(e instanceof StripeError ? `Stripe: ${e.message}` : "Couldn't change the subscription. Try again.", 502);
  }
}
