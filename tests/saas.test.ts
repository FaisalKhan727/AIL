import { describe, expect, it } from "vitest";
import { GRACE_DAYS, PLANS, computeEntitlements, limitMessage, mapStripeStatus, planForPrice, type SubSnapshot } from "@/lib/plans";
import { eventToPatch, formEncode, processOnce, signatureHeader, verifySignature } from "@/lib/stripe";
import { isBot, signupSchema, slugFor } from "@/lib/signup";

const DAY = 86_400_000;
const NOW = new Date("2026-12-10T00:00:00Z");
const days = (n: number) => new Date(NOW.getTime() + n * DAY);
const sub = (o: Partial<SubSnapshot> = {}): SubSnapshot => ({
  plan: "STARTER", status: "ACTIVE", trialEndsAt: null, currentPeriodEnd: null, pastDueAt: null, cancelAtPeriodEnd: false,
  maxEmployeesOverride: null, maxLocationsOverride: null, ...o,
});

describe("entitlements", () => {
  it("limits nothing when Stripe isn't configured", () => {
    const e = computeEntitlements(sub({ status: "TRIALING", trialEndsAt: days(-30) }), NOW, false);
    expect(e.mode).toBe("unmanaged");
    expect(e.readOnly).toBe(false);
    expect(e.maxEmployees).toBeNull();
    expect(e.features).toContain("publicApi");
  });
  it("treats companies without a subscription as grandfathered", () => {
    const e = computeEntitlements(null, NOW, true);
    expect(e.mode).toBe("legacy");
    expect(e.maxLocations).toBeNull();
    expect(e.readOnly).toBe(false);
  });
  it("applies the plan's limits and features", () => {
    const e = computeEntitlements(sub(), NOW, true);
    expect(e.maxEmployees).toBe(PLANS.STARTER.maxEmployees);
    expect(e.features).toEqual(["messaging"]);
    expect(computeEntitlements(sub({ plan: "PROFESSIONAL" }), NOW, true).features).toEqual(expect.arrayContaining(["clientPortal", "inspections"]));
    expect(computeEntitlements(sub({ plan: "PROFESSIONAL" }), NOW, true).features).not.toContain("publicApi");
  });
  it("prefers negotiated overrides", () => {
    const e = computeEntitlements(sub({ maxEmployeesOverride: 2, maxLocationsOverride: 1 }), NOW, true);
    expect([e.maxEmployees, e.maxLocations]).toEqual([2, 1]);
  });
  it("blocks the N+1th employee with an upgrade message", () => {
    expect(limitMessage("employees", 1, 1, 2, "Starter")).toBeNull();
    expect(limitMessage("employees", 2, 1, 2, "Starter")).toMatch(/allows 2 active employees/);
    expect(limitMessage("locations", 0, 6, 5, "Starter")).toMatch(/Upgrade/);
    expect(limitMessage("employees", 500, 1, null, "Enterprise")).toBeNull();
  });
});

describe("read-only grace", () => {
  it("keeps a trial fully open, then gives GRACE_DAYS after it ends", () => {
    const trial = computeEntitlements(sub({ status: "TRIALING", trialEndsAt: days(3) }), NOW, true);
    expect(trial).toMatchObject({ readOnly: false, inGrace: false, trialDaysLeft: 3 });
    const grace = computeEntitlements(sub({ status: "TRIALING", trialEndsAt: days(-2) }), NOW, true);
    expect(grace).toMatchObject({ readOnly: false, inGrace: true, trialDaysLeft: 0 });
    expect(grace.readOnlyAt?.toISOString()).toBe(days(GRACE_DAYS - 2).toISOString());
    const lapsed = computeEntitlements(sub({ status: "TRIALING", trialEndsAt: days(-GRACE_DAYS) }), NOW, true);
    expect(lapsed).toMatchObject({ readOnly: true, inGrace: false });
  });
  it("counts past-due grace from the first failed payment", () => {
    expect(computeEntitlements(sub({ status: "PAST_DUE", pastDueAt: days(-6) }), NOW, true).readOnly).toBe(false);
    expect(computeEntitlements(sub({ status: "PAST_DUE", pastDueAt: days(-8) }), NOW, true).readOnly).toBe(true);
  });
  it("a cancelled plan stays open until its period end plus grace", () => {
    expect(computeEntitlements(sub({ status: "CANCELED", currentPeriodEnd: days(10) }), NOW, true).readOnly).toBe(false);
    expect(computeEntitlements(sub({ status: "CANCELED", currentPeriodEnd: days(-1) }), NOW, true).inGrace).toBe(true);
    expect(computeEntitlements(sub({ status: "CANCELED", currentPeriodEnd: days(-30) }), NOW, true).readOnly).toBe(true);
  });
  it("never locks an active subscription", () => {
    expect(computeEntitlements(sub({ status: "ACTIVE", currentPeriodEnd: days(-100) }), NOW, true).readOnly).toBe(false);
  });
});

describe("webhook signatures", () => {
  const secret = "whsec_test_123";
  const payload = JSON.stringify({ id: "evt_1", type: "invoice.paid" });
  const t = 1_800_000_000;

  it("accepts a valid signature within tolerance", () => {
    expect(verifySignature(payload, signatureHeader(payload, secret, t), secret, t + 10)).toEqual({ ok: true, timestamp: t });
  });
  it("accepts when any of several v1 signatures matches (secret rotation)", () => {
    const good = signatureHeader(payload, secret, t).split(",")[1];
    expect(verifySignature(payload, `t=${t},v1=${"0".repeat(64)},${good}`, secret, t).ok).toBe(true);
  });
  it("refuses a tampered body, a wrong secret and a malformed header", () => {
    const h = signatureHeader(payload, secret, t);
    expect(verifySignature(payload.replace("evt_1", "evt_2"), h, secret, t)).toMatchObject({ ok: false, reason: "signature mismatch" });
    expect(verifySignature(payload, h, "whsec_other", t).ok).toBe(false);
    expect(verifySignature(payload, "v1=abc", secret, t)).toMatchObject({ ok: false, reason: "malformed signature" });
    expect(verifySignature(payload, null, secret, t).ok).toBe(false);
    expect(verifySignature(payload, h, "", t).ok).toBe(false);
  });
  it("refuses a replay outside the 5-minute tolerance, in either direction", () => {
    const h = signatureHeader(payload, secret, t);
    expect(verifySignature(payload, h, secret, t + 301)).toMatchObject({ ok: false, reason: "timestamp outside tolerance" });
    expect(verifySignature(payload, h, secret, t - 301).ok).toBe(false);
    expect(verifySignature(payload, h, secret, t + 300).ok).toBe(true);
  });
});

describe("event idempotency", () => {
  function memoryStore() {
    const seen = new Set<string>();
    return {
      seen,
      claim: async (id: string) => (seen.has(id) ? false : (seen.add(id), true)),
      release: async (id: string) => { seen.delete(id); },
    };
  }
  it("applies an event once, however often it's delivered", async () => {
    const store = memoryStore();
    let applied = 0;
    const ev = { id: "evt_a", type: "invoice.paid" };
    expect(await processOnce(store, ev, async () => { applied++; })).toBe("processed");
    expect(await processOnce(store, ev, async () => { applied++; })).toBe("duplicate");
    expect(await processOnce(store, ev, async () => { applied++; })).toBe("duplicate");
    expect(applied).toBe(1);
  });
  it("lets Stripe retry an event whose handler failed", async () => {
    const store = memoryStore();
    const ev = { id: "evt_b", type: "x" };
    await expect(processOnce(store, ev, async () => { throw new Error("db down"); })).rejects.toThrow("db down");
    expect(store.seen.has("evt_b")).toBe(false);
    expect(await processOnce(store, ev, async () => undefined)).toBe("processed");
  });
});

describe("Stripe events → subscription changes", () => {
  const env = { STRIPE_PRICE_STARTER: "price_s", STRIPE_PRICE_PROFESSIONAL: "price_p", STRIPE_PRICE_ENTERPRISE: "price_e" };
  it("maps prices and statuses", () => {
    expect(planForPrice("price_p", env)).toBe("PROFESSIONAL");
    expect(planForPrice("price_x", env)).toBeNull();
    expect(mapStripeStatus("past_due")).toBe("PAST_DUE");
    expect(mapStripeStatus("unpaid")).toBe("PAST_DUE");
    expect(mapStripeStatus("incomplete_expired")).toBe("CANCELED");
  });
  it("reads a subscription update", () => {
    const p = eventToPatch({
      id: "evt_1", type: "customer.subscription.updated", created: 1,
      data: { object: { id: "sub_1", customer: "cus_1", status: "active", cancel_at_period_end: true, items: { data: [{ price: { id: "price_e" }, quantity: 7, current_period_end: 1_800_000_000 }] }, metadata: { companyId: "co_1" } } },
    }, env)!;
    expect(p.match).toEqual({ stripeSubscriptionId: "sub_1", stripeCustomerId: "cus_1", companyId: "co_1" });
    expect(p.set).toMatchObject({ status: "ACTIVE", plan: "ENTERPRISE", seats: 7, cancelAtPeriodEnd: true, currentPeriodEnd: new Date(1_800_000_000_000) });
    expect(p.ordered).toBe(true);
  });
  it("treats deletion as cancelled and links checkout to the company", () => {
    expect(eventToPatch({ id: "e", type: "customer.subscription.deleted", created: 1, data: { object: { id: "sub_1", status: "active" } } }, env)!.set.status).toBe("CANCELED");
    const c = eventToPatch({ id: "e", type: "checkout.session.completed", created: 1, data: { object: { mode: "subscription", client_reference_id: "co_9", customer: "cus_9", subscription: "sub_9" } } }, env)!;
    expect(c).toMatchObject({ match: { companyId: "co_9" }, set: { stripeCustomerId: "cus_9", stripeSubscriptionId: "sub_9" } });
  });
  it("only lets a paid invoice clear a failed payment, not end a trial", () => {
    const paid = eventToPatch({ id: "e", type: "invoice.paid", created: 1, data: { object: { subscription: "sub_1" } } }, env)!;
    expect(paid.onlyFrom).toEqual(["PAST_DUE", "INCOMPLETE"]);
    expect(eventToPatch({ id: "e", type: "invoice.payment_failed", created: 1, data: { object: { subscription: "sub_1" } } }, env)!.set.status).toBe("PAST_DUE");
    expect(eventToPatch({ id: "e", type: "charge.refunded", created: 1, data: { object: {} } }, env)).toBeNull();
  });
  it("form-encodes nested params", () => {
    expect(decodeURIComponent(formEncode({ mode: "subscription", line_items: [{ price: "p", quantity: 3 }], metadata: { companyId: "c" } })))
      .toBe("mode=subscription&line_items[0][price]=p&line_items[0][quantity]=3&metadata[companyId]=c");
  });
});

describe("sign-up validation", () => {
  const good = { companyName: "Acme Security", abn: "51 824 753 556", state: "VIC", timezone: "Australia/Melbourne", ownerName: "Sam Owner", email: "Sam@Example.com", password: "correct horse battery", acceptTerms: true };
  it("accepts a complete form and normalises the email", () => {
    const r = signupSchema.safeParse(good);
    expect(r.success).toBe(true);
    expect(r.success && r.data.email).toBe("sam@example.com");
  });
  it("checks the ABN checksum, password length, state and terms", () => {
    const issue = (o: Record<string, unknown>) => { const r = signupSchema.safeParse({ ...good, ...o }); return r.success ? null : r.error.issues[0].path[0]; };
    expect(issue({ abn: "51 824 753 557" })).toBe("abn");
    expect(issue({ abn: "1234" })).toBe("abn");
    expect(issue({ password: "short" })).toBe("password");
    expect(issue({ state: "XX" })).toBe("state");
    expect(issue({ timezone: "Europe/London" })).toBe("timezone");
    expect(issue({ acceptTerms: false })).toBe("acceptTerms");
    expect(issue({ email: "nope" })).toBe("email");
  });
  it("spots the honeypot and builds a slug", () => {
    expect(isBot({ ...good, website: "http://spam" })).toBe(true);
    expect(isBot({ ...good, website: "" })).toBe(false);
    expect(isBot(null)).toBe(false);
    expect(slugFor("Ace & Co. Security!", "a1b2c3")).toBe("ace-co-security-a1b2c3");
  });
});
