// Plan enforcement and the Stripe side of billing.
//
//   entitlements(companyId)        what the company's plan and payment state allow
//   requireFeature(companyId, f)   null, or a 402 response naming the plan that includes it
//   employeeLimit / locationLimit  null, or a 402 response when adding would exceed the plan
//   readOnlyRefusal(companyId, …)  the console's global write lock for lapsed companies
//
// Without STRIPE_SECRET_KEY nothing here limits anything (self-hosted and
// demo installs). Companies that predate self-serve billing have no
// Subscription row, or a grandfathered ACTIVE Enterprise one, and are never
// limited either.
import { NextResponse } from "next/server";
import { headers } from "next/headers";
import { prisma } from "@/lib/prisma";
import {
  FEATURE_LABEL, PLAN_KEYS, PLANS, computeEntitlements, limitMessage,
  type Entitlements, type Feature, type PlanKey,
} from "@/lib/plans";
import { billingEnabled, eventToPatch, processOnce, stripe, type StripeEventLike } from "@/lib/stripe";

const cache = new Map<string, { at: number; e: Entitlements }>();
const TTL = 15_000;

export async function entitlements(companyId: string, now = new Date()): Promise<Entitlements> {
  const hit = cache.get(companyId);
  if (hit && now.getTime() - hit.at < TTL) return hit.e;
  const sub = billingEnabled() ? await prisma.subscription.findUnique({ where: { companyId } }) : null;
  const e = computeEntitlements(sub, now, billingEnabled());
  cache.set(companyId, { at: now.getTime(), e });
  return e;
}

/** Call after changing a subscription so this server sees it at once. */
export function forgetEntitlements(companyId?: string) {
  if (companyId) cache.delete(companyId);
  else cache.clear();
}

const UPGRADE = "/billing";

function payment(message: string, extra: Record<string, unknown> = {}) {
  return NextResponse.json({ error: message, upgradeUrl: UPGRADE, ...extra }, { status: 402 });
}

/** The cheapest plan that includes a feature. */
function planWith(f: Feature): PlanKey {
  return PLAN_KEYS.find((k) => PLANS[k].features.includes(f)) ?? "ENTERPRISE";
}

/** null when the company's plan includes the feature; otherwise a 402 with an upgrade link. */
export async function requireFeature(companyId: string, feature: Feature): Promise<NextResponse | null> {
  const e = await entitlements(companyId);
  if (e.features.includes(feature)) return null;
  return payment(`${FEATURE_LABEL[feature]} isn't included in your ${e.plan.name} plan. Upgrade to ${PLANS[planWith(feature)].name} in Billing to use it.`, { feature });
}

export const hasFeature = async (companyId: string, feature: Feature) => (await entitlements(companyId)).features.includes(feature);

/** null when `adding` more active employees fit the plan. */
export async function employeeLimit(companyId: string, adding = 1): Promise<NextResponse | null> {
  const e = await entitlements(companyId);
  if (e.maxEmployees === null || adding <= 0) return null;
  const current = await prisma.guard.count({ where: { companyId, active: true } });
  const msg = limitMessage("employees", current, adding, e.maxEmployees, e.plan.name);
  return msg ? payment(msg, { limit: e.maxEmployees, current }) : null;
}

/** null when `adding` more active locations fit the plan. */
export async function locationLimit(companyId: string, adding = 1): Promise<NextResponse | null> {
  const e = await entitlements(companyId);
  if (e.maxLocations === null || adding <= 0) return null;
  const current = await prisma.site.count({ where: { companyId, active: true } });
  const msg = limitMessage("locations", current, adding, e.maxLocations, e.plan.name);
  return msg ? payment(msg, { limit: e.maxLocations, current }) : null;
}

// Writes still allowed in read-only mode: paying (billing), contacting
// support, and marking messages read.
const READ_ONLY_ALLOWED = [/^\/api\/billing(\/|$)/, /^\/api\/help$/, /^\/api\/messaging\/conversations\/[^/]+\/read$/, /^\/api\/welcome$/];
const SAFE = new Set(["GET", "HEAD", "OPTIONS"]);

/**
 * The console's write lock: a 402 for a mutating request from a company
 * whose trial or payment lapsed more than GRACE_DAYS ago. Reads (including
 * payroll and exports) are never refused. `method` and `path` come from the
 * x-vigilo-method / x-vigilo-path headers middleware.ts sets.
 */
export async function readOnlyRefusal(companyId: string, method: string | null, path: string | null): Promise<NextResponse | null> {
  if (!method || SAFE.has(method.toUpperCase())) return null;
  if (path && READ_ONLY_ALLOWED.some((r) => r.test(path))) return null;
  const e = await entitlements(companyId);
  if (!e.readOnly) return null;
  return payment("Your Vigilo subscription has lapsed, so the console is read-only. An owner can restore full access from Billing; your data, timesheets and payroll exports are still available.", { readOnly: true });
}

/** readOnlyRefusal for the current request (called from requireAdmin). */
export async function consoleWriteLock(companyId: string): Promise<NextResponse | null> {
  const h = headers();
  return readOnlyRefusal(companyId, h.get("x-vigilo-method"), h.get("x-vigilo-path"));
}

// ---------------------------------------------------------------------------
// Stripe
// ---------------------------------------------------------------------------

export const activeEmployees = (companyId: string) => prisma.guard.count({ where: { companyId, active: true } });

/** Price shown for a plan: Stripe's amount, or null when not configured / unavailable. */
const priceCache = new Map<string, { at: number; v: { amount: number; currency: string; interval: string } | null }>();
export async function planPrice(plan: PlanKey): Promise<{ amount: number; currency: string; interval: string } | null> {
  const id = process.env[PLANS[plan].priceEnv];
  if (!id || !billingEnabled()) return null;
  const hit = priceCache.get(id);
  if (hit && Date.now() - hit.at < 10 * 60_000) return hit.v;
  let v: { amount: number; currency: string; interval: string } | null = null;
  try {
    const p = await stripe<{ unit_amount?: number | null; currency?: string; recurring?: { interval?: string } }>("GET", `/prices/${encodeURIComponent(id)}`);
    if (typeof p.unit_amount === "number") v = { amount: p.unit_amount, currency: (p.currency || "aud").toUpperCase(), interval: p.recurring?.interval || "month" };
  } catch (err) {
    console.warn("[billing] couldn't fetch price", plan, err instanceof Error ? err.message : err);
  }
  priceCache.set(id, { at: Date.now(), v });
  return v;
}

/** Stores the event id and applies its change, once per event. */
export async function handleStripeEvent(event: StripeEventLike): Promise<"processed" | "duplicate" | "ignored"> {
  const patch = eventToPatch(event);
  const store = {
    claim: async (id: string, type: string) => {
      try {
        await prisma.stripeEvent.create({ data: { id, type } });
        return true;
      } catch (e) {
        if ((e as { code?: string }).code === "P2002") return false;
        throw e;
      }
    },
    release: async (id: string) => { await prisma.stripeEvent.delete({ where: { id } }).catch(() => undefined); },
  };
  const r = await processOnce(store, event, async () => {
    if (!patch) return;
    const { companyId, stripeCustomerId, stripeSubscriptionId } = patch.match;
    const or = [
      ...(stripeSubscriptionId ? [{ stripeSubscriptionId }] : []),
      ...(stripeCustomerId ? [{ stripeCustomerId }] : []),
      ...(companyId ? [{ companyId }] : []),
    ];
    if (!or.length) return;
    const sub = await prisma.subscription.findFirst({ where: { OR: or } });
    if (!sub) {
      console.warn("[billing] webhook for an unknown subscription", event.type, event.id);
      return;
    }
    const at = new Date(event.created * 1000);
    if (patch.ordered && sub.lastEventAt && at < sub.lastEventAt) return; // older than what we have
    if (patch.onlyFrom && !patch.onlyFrom.includes(sub.status as never)) return;
    const set = { ...patch.set };
    const next = set.status ?? sub.status;
    await prisma.subscription.update({
      where: { id: sub.id },
      data: {
        ...set,
        // Read-only starts GRACE_DAYS after the first failed payment.
        pastDueAt: next === "PAST_DUE" ? (sub.status === "PAST_DUE" && sub.pastDueAt ? sub.pastDueAt : at) : null,
        ...(patch.ordered ? { lastEventAt: at } : {}),
      },
    });
    forgetEntitlements(sub.companyId);
  });
  return r === "duplicate" ? "duplicate" : patch ? "processed" : "ignored";
}

/**
 * Sets the Stripe subscription quantity to the company's active employees
 * when it differs from what was last sent. Run daily (cron) and after the
 * billing page is opened, so mid-month changes are prorated by Stripe.
 */
export async function syncSeats(companyId: string): Promise<{ seats: number; changed: boolean }> {
  const sub = await prisma.subscription.findUnique({ where: { companyId } });
  const seats = Math.max(1, await activeEmployees(companyId));
  if (!billingEnabled() || !sub?.stripeSubscriptionId || sub.status === "CANCELED") return { seats, changed: false };
  if (sub.seats === seats) {
    await prisma.subscription.update({ where: { id: sub.id }, data: { seatsSyncedAt: new Date() } });
    return { seats, changed: false };
  }
  const s = await stripe<{ items?: { data?: { id: string }[] } }>("GET", `/subscriptions/${encodeURIComponent(sub.stripeSubscriptionId)}`);
  const item = s.items?.data?.[0]?.id;
  if (!item) return { seats, changed: false };
  await stripe("POST", `/subscription_items/${encodeURIComponent(item)}`, { quantity: seats, proration_behavior: "create_prorations" }, `seats-${sub.id}-${seats}-${new Date().toISOString().slice(0, 10)}`);
  await prisma.subscription.update({ where: { id: sub.id }, data: { seats, seatsSyncedAt: new Date() } });
  return { seats, changed: true };
}

/** Every linked, live subscription; for the daily cron. */
export async function syncAllSeats(): Promise<{ checked: number; changed: number; failed: number }> {
  const subs = await prisma.subscription.findMany({ where: { stripeSubscriptionId: { not: null }, status: { not: "CANCELED" } }, select: { companyId: true } });
  let changed = 0;
  let failed = 0;
  for (const s of subs) {
    try {
      if ((await syncSeats(s.companyId)).changed) changed++;
    } catch (err) {
      failed++;
      console.error("[billing] seat sync failed", s.companyId, err instanceof Error ? err.message : err);
    }
  }
  return { checked: subs.length, changed, failed };
}
