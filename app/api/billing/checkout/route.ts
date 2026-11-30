import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { jsonError, requireOwner } from "@/lib/api";
import { PLANS, PLAN_KEYS } from "@/lib/plans";
import { StripeError, billingEnabled, stripe } from "@/lib/stripe";
import { activeEmployees, forgetEntitlements } from "@/lib/server/subscription";

const schema = z.object({ plan: z.enum(PLAN_KEYS) });
const baseUrl = () => (process.env.PUBLIC_BASE_URL || process.env.NEXTAUTH_URL || "").replace(/\/+$/, "");

/**
 * Subscribe or change plan. Without a live Stripe subscription this opens
 * Stripe Checkout (returns its URL); with one, it switches the price on the
 * existing subscription (prorated) and Stripe's webhook confirms it.
 */
export async function POST(req: Request) {
  const auth = await requireOwner();
  if ("error" in auth) return auth.error;
  if (!billingEnabled()) return jsonError("Billing isn't configured on this server.", 503);
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return jsonError("Choose a plan.", 400);
  const plan = parsed.data.plan;
  const price = process.env[PLANS[plan].priceEnv];
  if (!price) return jsonError(`The ${PLANS[plan].name} plan has no Stripe price yet (${PLANS[plan].priceEnv}).`, 503);
  const companyId = auth.companyId;
  const sub = await prisma.subscription.upsert({ where: { companyId }, update: {}, create: { companyId, plan, status: "INCOMPLETE" } });
  const seats = Math.max(1, await activeEmployees(companyId));
  try {
    if (sub.stripeSubscriptionId && sub.status !== "CANCELED") {
      const s = await stripe<{ items?: { data?: { id: string }[] } }>("GET", `/subscriptions/${encodeURIComponent(sub.stripeSubscriptionId)}`);
      const item = s.items?.data?.[0]?.id;
      if (!item) return jsonError("Your Stripe subscription has no items. Use Manage billing to fix it.", 409);
      await stripe("POST", `/subscriptions/${encodeURIComponent(sub.stripeSubscriptionId)}`, {
        items: [{ id: item, price, quantity: seats }],
        proration_behavior: "create_prorations",
        cancel_at_period_end: false,
      });
      await prisma.subscription.update({ where: { id: sub.id }, data: { plan, seats, cancelAtPeriodEnd: false } });
      forgetEntitlements(companyId);
      return NextResponse.json({ updated: true });
    }

    let customer = sub.stripeCustomerId;
    if (!customer) {
      const company = await prisma.company.findUniqueOrThrow({ where: { id: companyId }, select: { name: true } });
      const owner = await prisma.adminUser.findUnique({ where: { id: auth.userId }, select: { email: true } });
      const c = await stripe<{ id: string }>("POST", "/customers", { name: company.name, email: owner?.email, metadata: { companyId } }, `customer-${companyId}`);
      customer = c.id;
      await prisma.subscription.update({ where: { id: sub.id }, data: { stripeCustomerId: customer } });
    }
    // Keep what's left of the app trial (Stripe needs a trial end at least 48 hours away).
    const trialEnd = sub.status === "TRIALING" && sub.trialEndsAt && sub.trialEndsAt.getTime() > Date.now() + 49 * 3_600_000 ? Math.floor(sub.trialEndsAt.getTime() / 1000) : undefined;
    const session = await stripe<{ url: string }>("POST", "/checkout/sessions", {
      mode: "subscription",
      customer,
      client_reference_id: companyId,
      line_items: [{ price, quantity: seats }],
      subscription_data: { metadata: { companyId, plan }, ...(trialEnd ? { trial_end: trialEnd } : {}) },
      metadata: { companyId, plan },
      success_url: `${baseUrl()}/billing?checkout=success`,
      cancel_url: `${baseUrl()}/billing?checkout=cancelled`,
    });
    return NextResponse.json({ url: session.url });
  } catch (e) {
    console.error("[billing] checkout", e);
    return jsonError(e instanceof StripeError ? `Stripe: ${e.message}` : "Couldn't start checkout. Try again.", 502);
  }
}
