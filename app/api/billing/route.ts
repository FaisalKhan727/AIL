import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireOwner } from "@/lib/api";
import { FEATURES, FEATURE_LABEL, PLAN_KEYS, PLANS } from "@/lib/plans";
import { billingEnabled } from "@/lib/stripe";
import { activeEmployees, entitlements, planPrice, syncSeats } from "@/lib/server/subscription";

// The owner's billing page: plan, status, usage against limits, prices from
// Stripe, and SMS usage.
export async function GET() {
  const auth = await requireOwner();
  if ("error" in auth) return auth.error;
  const companyId = auth.companyId;
  const since = new Date(Date.now() - 180 * 86_400_000);
  const [ent, sub, employees, locations, sms, prices] = await Promise.all([
    entitlements(companyId),
    prisma.subscription.findUnique({ where: { companyId } }),
    activeEmployees(companyId),
    prisma.site.count({ where: { companyId, active: true } }),
    prisma.smsLog.findMany({ where: { guard: { companyId }, receivedAt: { gte: since } }, select: { direction: true, status: true, receivedAt: true, body: true } }),
    Promise.all(PLAN_KEYS.map(async (k) => [k, await planPrice(k)] as const)),
  ]);
  // Keep Stripe's quantity current when the owner looks (the daily cron does the rest).
  if (sub?.stripeSubscriptionId) syncSeats(companyId).catch((e) => console.warn("[billing] seat sync", e instanceof Error ? e.message : e));

  const months = new Map<string, { month: string; outbound: number; inbound: number; failed: number; segments: number }>();
  for (const m of sms) {
    const key = m.receivedAt.toISOString().slice(0, 7);
    const row = months.get(key) ?? { month: key, outbound: 0, inbound: 0, failed: 0, segments: 0 };
    if (m.direction === "OUTBOUND") {
      row.outbound++;
      row.segments += Math.max(1, Math.ceil(m.body.length / 153));
      if (m.status === "failed" || m.status === "undelivered") row.failed++;
    } else row.inbound++;
    months.set(key, row);
  }
  const priceOf = Object.fromEntries(prices);
  return NextResponse.json({
    configured: {
      stripe: billingEnabled(),
      webhook: Boolean(process.env.STRIPE_WEBHOOK_SECRET),
      prices: Object.fromEntries(PLAN_KEYS.map((k) => [k, Boolean(process.env[PLANS[k].priceEnv])])),
    },
    entitlements: { ...ent, plan: ent.plan.key, planName: ent.plan.name },
    subscription: sub && {
      plan: sub.plan, status: sub.status, trialEndsAt: sub.trialEndsAt, currentPeriodEnd: sub.currentPeriodEnd, cancelAtPeriodEnd: sub.cancelAtPeriodEnd,
      seats: sub.seats, seatsSyncedAt: sub.seatsSyncedAt, linked: Boolean(sub.stripeSubscriptionId), hasCustomer: Boolean(sub.stripeCustomerId),
    },
    usage: { employees, locations },
    plans: PLAN_KEYS.map((k) => ({
      key: k, name: PLANS[k].name, summary: PLANS[k].summary, maxEmployees: PLANS[k].maxEmployees, maxLocations: PLANS[k].maxLocations,
      features: FEATURES.map((f) => ({ key: f, label: FEATURE_LABEL[f], included: PLANS[k].features.includes(f) })),
      price: priceOf[k] ?? null,
    })),
    sms: Array.from(months.values()).sort((a, b) => b.month.localeCompare(a.month)),
  });
}
