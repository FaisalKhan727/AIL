// Subscription plans and what each one allows. Pure (no database), so the
// rules are unit-tested (tests/plans.test.ts) and shared by the server
// (lib/server/subscription.ts) and the billing page.
//
// Prices are not here: each plan is a per-employee monthly Stripe Price whose
// id comes from the environment (STRIPE_PRICE_STARTER, ...). The billing page
// shows the amount Stripe returns for it, or "Set in Stripe".

export const PLAN_KEYS = ["STARTER", "PROFESSIONAL", "ENTERPRISE"] as const;
export type PlanKey = (typeof PLAN_KEYS)[number];

export const FEATURES = ["clientPortal", "inspections", "publicApi", "messaging", "customForms"] as const;
export type Feature = (typeof FEATURES)[number];

export const FEATURE_LABEL: Record<Feature, string> = {
  clientPortal: "Client portal",
  inspections: "Supervisor inspections",
  publicApi: "Public API and webhooks",
  messaging: "Staff messaging",
  customForms: "Custom forms",
};

export interface PlanDef {
  key: PlanKey;
  name: string;
  summary: string;
  /** null: unlimited. */
  maxEmployees: number | null;
  maxLocations: number | null;
  features: Feature[];
  /** Environment variable holding the Stripe Price id (per active employee per month). */
  priceEnv: string;
}

export const PLANS: Record<PlanKey, PlanDef> = {
  STARTER: {
    key: "STARTER", name: "Starter", summary: "Rostering, timesheets, compliance and payroll for a small team.",
    maxEmployees: 25, maxLocations: 5, features: ["messaging"], priceEnv: "STRIPE_PRICE_STARTER",
  },
  PROFESSIONAL: {
    key: "PROFESSIONAL", name: "Professional", summary: "Everything in Starter plus client portal and inspections.",
    maxEmployees: 250, maxLocations: 50, features: ["messaging", "clientPortal", "inspections", "customForms"], priceEnv: "STRIPE_PRICE_PROFESSIONAL",
  },
  ENTERPRISE: {
    key: "ENTERPRISE", name: "Enterprise", summary: "No limits, plus the public API and webhooks.",
    maxEmployees: null, maxLocations: null, features: ["messaging", "clientPortal", "inspections", "publicApi", "customForms"], priceEnv: "STRIPE_PRICE_ENTERPRISE",
  },
};

/** The plan a new sign-up trials. */
export const TRIAL_PLAN: PlanKey = "PROFESSIONAL";
export const TRIAL_DAYS = 14;
/** Unpaid companies keep full access this long after the trial or a failed payment, then become read-only. */
export const GRACE_DAYS = 7;
const DAY = 86_400_000;

export const isPlanKey = (k: unknown): k is PlanKey => typeof k === "string" && (PLAN_KEYS as readonly string[]).includes(k);
export const planDef = (k: string | null | undefined): PlanDef => (isPlanKey(k) ? PLANS[k] : PLANS[TRIAL_PLAN]);

/** Stripe Price id → plan, from the environment. */
export function planForPrice(priceId: string | null | undefined, env: Record<string, string | undefined> = process.env): PlanKey | null {
  if (!priceId) return null;
  return PLAN_KEYS.find((k) => env[PLANS[k].priceEnv] === priceId) ?? null;
}

export const SUB_STATUSES = ["TRIALING", "ACTIVE", "PAST_DUE", "CANCELED", "INCOMPLETE"] as const;
export type SubStatus = (typeof SUB_STATUSES)[number];

export interface SubSnapshot {
  plan: string;
  status: string;
  trialEndsAt: Date | null;
  currentPeriodEnd: Date | null;
  pastDueAt: Date | null;
  cancelAtPeriodEnd: boolean;
  maxEmployeesOverride: number | null;
  maxLocationsOverride: number | null;
  updatedAt?: Date | null;
}

export type BillingMode =
  /** STRIPE_SECRET_KEY isn't set: self-hosted or demo install, nothing is limited. */
  | "unmanaged"
  /** Company predates self-serve billing (no subscription row). */
  | "legacy"
  | "managed";

export interface Entitlements {
  mode: BillingMode;
  plan: PlanDef;
  status: SubStatus | "NONE";
  maxEmployees: number | null;
  maxLocations: number | null;
  features: Feature[];
  /** Writes refused (console); reads, payroll exports and billing still work. */
  readOnly: boolean;
  /** Within the 7 days after the trial ended or a payment failed. */
  inGrace: boolean;
  trialDaysLeft: number | null;
  /** When read-only mode starts (or started), while unpaid. */
  readOnlyAt: Date | null;
}

const UNLIMITED: Omit<Entitlements, "mode" | "status"> = {
  plan: PLANS.ENTERPRISE, maxEmployees: null, maxLocations: null, features: [...PLANS.ENTERPRISE.features],
  readOnly: false, inGrace: false, trialDaysLeft: null, readOnlyAt: null,
};

/**
 * When an unpaid company's access lapses (grace start), or null when it's
 * paid up. Trial: the trial end. Past due: when payment first failed.
 * Cancelled: the end of the last paid period. Incomplete (checkout started,
 * first payment failed): the trial end.
 */
export function unpaidSince(s: SubSnapshot, now: Date): Date | null {
  switch (s.status) {
    case "ACTIVE": return null;
    case "TRIALING": return s.trialEndsAt ?? null;
    case "PAST_DUE": return s.pastDueAt ?? s.currentPeriodEnd ?? now;
    case "CANCELED": return s.currentPeriodEnd ?? s.updatedAt ?? now;
    case "INCOMPLETE": return s.trialEndsAt ?? s.updatedAt ?? now;
    default: return now;
  }
}

export function computeEntitlements(sub: SubSnapshot | null, now: Date, billingEnabled: boolean): Entitlements {
  if (!billingEnabled) return { ...UNLIMITED, mode: "unmanaged", status: sub && isStatus(sub.status) ? sub.status : "NONE" };
  if (!sub) return { ...UNLIMITED, mode: "legacy", status: "NONE" };
  const plan = planDef(sub.plan);
  const status: SubStatus = isStatus(sub.status) ? sub.status : "INCOMPLETE";
  const since = unpaidSince(sub, now);
  const lapsed = since !== null && now.getTime() >= since.getTime();
  const readOnlyAt = since ? new Date(since.getTime() + GRACE_DAYS * DAY) : null;
  const readOnly = lapsed && now.getTime() >= readOnlyAt!.getTime();
  const trialDaysLeft = status === "TRIALING" && sub.trialEndsAt ? Math.max(0, Math.ceil((sub.trialEndsAt.getTime() - now.getTime()) / DAY)) : null;
  return {
    mode: "managed",
    plan,
    status,
    maxEmployees: sub.maxEmployeesOverride ?? plan.maxEmployees,
    maxLocations: sub.maxLocationsOverride ?? plan.maxLocations,
    features: [...plan.features],
    readOnly,
    inGrace: lapsed && !readOnly,
    trialDaysLeft,
    readOnlyAt,
  };
}

function isStatus(s: string): s is SubStatus {
  return (SUB_STATUSES as readonly string[]).includes(s);
}

/** Message when adding `adding` more to `current` would exceed `limit`, else null. */
export function limitMessage(what: "employees" | "locations", current: number, adding: number, limit: number | null, planName: string): string | null {
  if (limit === null || current + adding <= limit) return null;
  const noun = what === "employees" ? "active employees" : "active locations";
  return `Your ${planName} plan allows ${limit} ${noun} and you have ${current}. Upgrade your plan in Billing to add more.`;
}

/** Stripe subscription status → ours. */
export function mapStripeStatus(s: string): SubStatus {
  switch (s) {
    case "trialing": return "TRIALING";
    case "active": return "ACTIVE";
    case "past_due":
    case "unpaid":
    case "paused": return "PAST_DUE";
    case "canceled":
    case "incomplete_expired": return "CANCELED";
    default: return "INCOMPLETE";
  }
}
