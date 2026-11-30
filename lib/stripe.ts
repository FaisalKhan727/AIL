// Stripe over plain fetch (no SDK): form-encoded requests, webhook signature
// checks and mapping subscription events onto our Subscription row. The
// pure parts (signatures, event → change) are unit-tested.
import { createHmac, timingSafeEqual } from "crypto";
import { mapStripeStatus, planForPrice, type PlanKey, type SubStatus } from "@/lib/plans";

export const billingEnabled = (env: Record<string, string | undefined> = process.env) => Boolean(env.STRIPE_SECRET_KEY);

// ---------------------------------------------------------------------------
// Webhook signatures (Stripe-Signature: t=<unix>,v1=<hex hmac>[,v1=...])
// ---------------------------------------------------------------------------

/** Signatures older (or further in the future) than this are refused, so a captured delivery can't be replayed later. */
export const SIGNATURE_TOLERANCE_S = 300;

export type SignatureResult = { ok: true; timestamp: number } | { ok: false; reason: string };

export function signPayload(payload: string, secret: string, timestamp: number): string {
  return createHmac("sha256", secret).update(`${timestamp}.${payload}`, "utf8").digest("hex");
}

/** Builds a Stripe-Signature header (for tests and the e2e script). */
export function signatureHeader(payload: string, secret: string, timestamp = Math.floor(Date.now() / 1000)): string {
  return `t=${timestamp},v1=${signPayload(payload, secret, timestamp)}`;
}

export function verifySignature(payload: string, header: string | null, secret: string, nowS = Math.floor(Date.now() / 1000), toleranceS = SIGNATURE_TOLERANCE_S): SignatureResult {
  if (!secret) return { ok: false, reason: "no webhook secret configured" };
  if (!header) return { ok: false, reason: "missing signature" };
  let t: number | null = null;
  const sigs: string[] = [];
  for (const part of header.split(",")) {
    const i = part.indexOf("=");
    if (i < 0) continue;
    const k = part.slice(0, i).trim();
    const v = part.slice(i + 1).trim();
    if (k === "t" && /^\d+$/.test(v)) t = Number(v);
    else if (k === "v1" && /^[0-9a-f]{64}$/i.test(v)) sigs.push(v.toLowerCase());
  }
  if (t === null || sigs.length === 0) return { ok: false, reason: "malformed signature" };
  if (Math.abs(nowS - t) > toleranceS) return { ok: false, reason: "timestamp outside tolerance" };
  const want = Buffer.from(signPayload(payload, secret, t), "hex");
  const match = sigs.some((s) => {
    const got = Buffer.from(s, "hex");
    return got.length === want.length && timingSafeEqual(got, want);
  });
  return match ? { ok: true, timestamp: t } : { ok: false, reason: "signature mismatch" };
}

// ---------------------------------------------------------------------------
// Events → subscription changes
// ---------------------------------------------------------------------------

export interface StripeEventLike {
  id: string;
  type: string;
  created: number;
  data: { object: Record<string, unknown> };
}

/** What an event changes. companyId / customer / subscription identify the row. */
export interface SubPatch {
  match: { companyId?: string; stripeCustomerId?: string; stripeSubscriptionId?: string };
  set: Partial<{
    plan: PlanKey;
    status: SubStatus;
    currentPeriodEnd: Date | null;
    trialEndsAt: Date | null;
    cancelAtPeriodEnd: boolean;
    stripeCustomerId: string;
    stripeSubscriptionId: string | null;
    seats: number;
  }>;
  /** Subscription-object events carry the full state; only apply them if newer than the last one applied. */
  ordered: boolean;
  /** Apply only when the current status is one of these. */
  onlyFrom?: SubStatus[];
}

const str = (v: unknown): string | undefined => (typeof v === "string" && v ? v : undefined);
const idOf = (v: unknown): string | undefined => str(v) ?? (v && typeof v === "object" ? str((v as { id?: unknown }).id) : undefined);
const date = (v: unknown): Date | null => (typeof v === "number" && v > 0 ? new Date(v * 1000) : null);

/** The change an event makes, or null for events we don't act on. */
export function eventToPatch(e: StripeEventLike, env: Record<string, string | undefined> = process.env): SubPatch | null {
  const o = e.data?.object ?? {};
  const meta = (o.metadata && typeof o.metadata === "object" ? o.metadata : {}) as Record<string, unknown>;
  switch (e.type) {
    case "checkout.session.completed": {
      if (o.mode !== "subscription") return null;
      const companyId = str(o.client_reference_id) ?? str(meta.companyId);
      const customer = idOf(o.customer);
      const subscription = idOf(o.subscription);
      if (!companyId || !customer) return null;
      return { match: { companyId }, set: { stripeCustomerId: customer, ...(subscription ? { stripeSubscriptionId: subscription } : {}) }, ordered: false };
    }
    case "customer.subscription.created":
    case "customer.subscription.updated":
    case "customer.subscription.deleted":
    case "customer.subscription.paused":
    case "customer.subscription.resumed": {
      const subId = idOf(o.id);
      if (!subId) return null;
      const items = ((o.items as { data?: unknown[] } | undefined)?.data ?? []) as { price?: { id?: string }; quantity?: number; current_period_end?: number }[];
      const plan = planForPrice(items[0]?.price?.id, env);
      // Newer API versions put the period on the item, older on the subscription.
      const periodEnd = date(o.current_period_end) ?? date(items[0]?.current_period_end);
      const status = e.type === "customer.subscription.deleted" ? "CANCELED" : mapStripeStatus(String(o.status ?? ""));
      return {
        match: { stripeSubscriptionId: subId, stripeCustomerId: idOf(o.customer), companyId: str(meta.companyId) },
        set: {
          status,
          stripeSubscriptionId: subId,
          ...(idOf(o.customer) ? { stripeCustomerId: idOf(o.customer)! } : {}),
          ...(plan ? { plan } : {}),
          currentPeriodEnd: periodEnd,
          ...(o.trial_end !== undefined ? { trialEndsAt: date(o.trial_end) } : {}),
          cancelAtPeriodEnd: o.cancel_at_period_end === true,
          ...(typeof items[0]?.quantity === "number" ? { seats: items[0].quantity } : {}),
        },
        ordered: true,
      };
    }
    case "invoice.payment_failed": {
      const subId = idOf(o.subscription) ?? idOf((o.parent as { subscription_details?: { subscription?: unknown } } | undefined)?.subscription_details?.subscription);
      if (!subId) return null;
      return { match: { stripeSubscriptionId: subId }, set: { status: "PAST_DUE" }, ordered: true };
    }
    case "invoice.paid":
    case "invoice.payment_succeeded": {
      const subId = idOf(o.subscription) ?? idOf((o.parent as { subscription_details?: { subscription?: unknown } } | undefined)?.subscription_details?.subscription);
      if (!subId) return null;
      // Clears a failed payment. A $0 trial invoice mustn't turn a trial into ACTIVE.
      return { match: { stripeSubscriptionId: subId }, set: { status: "ACTIVE" }, ordered: true, onlyFrom: ["PAST_DUE", "INCOMPLETE"] };
    }
    default:
      return null;
  }
}

/**
 * Applies `handler` once per event id. `claim` records the id and returns
 * false when it was already recorded (a retry or replay); the handler runs
 * only for a fresh claim. If the handler throws, `release` forgets the id so
 * Stripe's retry can try again.
 */
export async function processOnce(
  store: { claim(id: string, type: string): Promise<boolean>; release(id: string): Promise<void> },
  event: { id: string; type: string },
  handler: () => Promise<void>,
): Promise<"processed" | "duplicate"> {
  if (!(await store.claim(event.id, event.type))) return "duplicate";
  try {
    await handler();
  } catch (err) {
    await store.release(event.id);
    throw err;
  }
  return "processed";
}

// ---------------------------------------------------------------------------
// API calls
// ---------------------------------------------------------------------------

/** Form-encodes nested params the way Stripe expects (a[b][0][c]=...). */
export function formEncode(params: Record<string, unknown>, prefix = ""): string {
  const out: string[] = [];
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null) continue;
    const key = prefix ? `${prefix}[${k}]` : k;
    if (Array.isArray(v)) v.forEach((item, i) => {
      if (item && typeof item === "object") out.push(formEncode(item as Record<string, unknown>, `${key}[${i}]`));
      else out.push(`${encodeURIComponent(`${key}[${i}]`)}=${encodeURIComponent(String(item))}`);
    });
    else if (typeof v === "object") out.push(formEncode(v as Record<string, unknown>, key));
    else out.push(`${encodeURIComponent(key)}=${encodeURIComponent(String(v))}`);
  }
  return out.filter(Boolean).join("&");
}

export class StripeError extends Error {
  constructor(message: string, public status: number) { super(message); }
}

/** STRIPE_API_BASE lets tests point at a local stand-in. */
export async function stripe<T = Record<string, unknown>>(method: "GET" | "POST" | "DELETE", path: string, params?: Record<string, unknown>, idempotencyKey?: string): Promise<T> {
  const key = process.env.STRIPE_SECRET_KEY;
  if (!key) throw new StripeError("Stripe isn't configured.", 503);
  const base = (process.env.STRIPE_API_BASE || "https://api.stripe.com").replace(/\/$/, "");
  const body = params && method !== "GET" ? formEncode(params) : undefined;
  const qs = params && method === "GET" ? `?${formEncode(params)}` : "";
  const res = await fetch(`${base}/v1${path}${qs}`, {
    method,
    headers: {
      authorization: `Bearer ${key}`,
      ...(body !== undefined ? { "content-type": "application/x-www-form-urlencoded" } : {}),
      ...(idempotencyKey ? { "idempotency-key": idempotencyKey } : {}),
    },
    body,
    signal: AbortSignal.timeout(15_000),
    cache: "no-store",
  });
  const json = (await res.json().catch(() => ({}))) as T & { error?: { message?: string } };
  if (!res.ok) throw new StripeError(json.error?.message || `Stripe returned HTTP ${res.status}`, res.status);
  return json;
}
