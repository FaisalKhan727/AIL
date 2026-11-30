import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { jsonError, requireOwner } from "@/lib/api";
import { StripeError, billingEnabled, stripe } from "@/lib/stripe";

const baseUrl = () => (process.env.PUBLIC_BASE_URL || process.env.NEXTAUTH_URL || "").replace(/\/+$/, "");

// Stripe's customer portal: card, invoices and receipts, cancellation.
export async function POST() {
  const auth = await requireOwner();
  if ("error" in auth) return auth.error;
  if (!billingEnabled()) return jsonError("Billing isn't configured on this server.", 503);
  const sub = await prisma.subscription.findUnique({ where: { companyId: auth.companyId } });
  if (!sub?.stripeCustomerId) return jsonError("There's no billing account yet. Choose a plan first.", 409);
  try {
    const s = await stripe<{ url: string }>("POST", "/billing_portal/sessions", { customer: sub.stripeCustomerId, return_url: `${baseUrl()}/billing` });
    return NextResponse.json({ url: s.url });
  } catch (e) {
    console.error("[billing] portal", e);
    return jsonError(e instanceof StripeError ? `Stripe: ${e.message}` : "Couldn't open billing. Try again.", 502);
  }
}
