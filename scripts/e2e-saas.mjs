// End-to-end check of self-serve sign-up, onboarding and subscription
// enforcement against a running production build with billing switched on.
// Signs up a new company in the browser, confirms the email from EmailLog,
// signs in, follows the welcome checklist, hits a plan limit, drives the
// subscription through Stripe webhooks (signed with a test secret) into
// read-only mode and back, and checks the seeded company is unaffected.
// Everything it creates is removed at the end.
//
//   STRIPE_SECRET_KEY=sk_test_e2e STRIPE_WEBHOOK_SECRET=whsec_e2e STRIPE_API_BASE=http://127.0.0.1:9 \
//   STRIPE_PRICE_STARTER=price_e2e_starter STRIPE_PRICE_PROFESSIONAL=price_e2e_pro STRIPE_PRICE_ENTERPRISE=price_e2e_ent \
//   NEXTAUTH_URL=http://localhost:3700 npx next start -p 3700 > server.log 2>&1 &
//   BASE_URL=http://localhost:3700 node scripts/e2e-saas.mjs
//
// STRIPE_API_BASE points at a closed port so no request reaches Stripe;
// price lookups fail and the billing page shows "Set in Stripe".
// Needs Playwright (PLAYWRIGHT_DIR, default the global install).
import { createRequire } from "node:module";
import { createHmac } from "node:crypto";
import path from "node:path";
import { PrismaClient } from "@prisma/client";

const require = createRequire(path.join(process.env.PLAYWRIGHT_DIR || "/opt/node-tools/node_modules", "noop.js"));
const { chromium } = require("playwright");

const BASE = process.env.BASE_URL || "http://localhost:3700";
const SHOTS = process.env.SHOT_DIR || "/tmp";
const WHSEC = process.env.STRIPE_WEBHOOK_SECRET || "whsec_e2e";
const PRICE_PRO = process.env.STRIPE_PRICE_PROFESSIONAL || "price_e2e_pro";
const SEEDED = { companyId: "co_auswide", email: "info@auswidesecurityexperts.com.au", password: "Auswide@2016" };
const TAG = `e2e-saas-${Date.now().toString(36)}`;
const EMAIL = `${TAG}@example.com`;
const BOT_EMAIL = `${TAG}-bot@example.com`;
const PASSWORD = "a long enough passphrase";
const ABN = "51 824 753 556";
const PHONES = ["+61491570951", "+61491570952", "+61491570953"];
// A 1x1 PNG for the logo.
const LOGO = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const prisma = new PrismaClient();
const results = [];
function check(name, ok, detail = "") {
  results.push({ name, ok: Boolean(ok) });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  — ${detail}` : ""}`);
}
async function json(res) { try { return await res.json(); } catch { return null; } }

const state = { companyId: null, eventIds: [], seededSiteIds: [] };

/** Deletes every row of the test company, table by table (retrying for foreign-key order), then the company. */
async function cleanup() {
  for (const id of state.seededSiteIds) await prisma.site.deleteMany({ where: { id } });
  if (state.eventIds.length) await prisma.stripeEvent.deleteMany({ where: { id: { in: state.eventIds } } });
  const ids = (await prisma.company.findMany({ where: { OR: [{ slug: { startsWith: TAG } }, { adminUsers: { some: { email: { in: [EMAIL, BOT_EMAIL] } } } }, ...(state.companyId ? [{ id: state.companyId }] : [])] }, select: { id: true } })).map((c) => c.id);
  if (!ids.length) return;
  const tables = (await prisma.$queryRawUnsafe(`SELECT table_name FROM information_schema.columns WHERE table_schema = 'public' AND column_name = 'companyId' AND table_name <> 'Company'`)).map((r) => r.table_name);
  for (const companyId of ids) {
    // Rows that hang off a guard without their own companyId.
    await prisma.smsLog.deleteMany({ where: { guard: { companyId } } }).catch(() => undefined);
    let pending = [...tables];
    for (let pass = 0; pass < 8 && pending.length; pass++) {
      const failed = [];
      for (const t of pending) {
        try { await prisma.$executeRawUnsafe(`DELETE FROM "${t}" WHERE "companyId" = $1`, companyId); } catch { failed.push(t); }
      }
      pending = failed;
    }
    if (pending.length) console.warn("cleanup: couldn't empty", pending.join(", "));
    await prisma.company.delete({ where: { id: companyId } });
  }
}

function signedEvent(type, object, { created = Math.floor(Date.now() / 1000), sigTime = Math.floor(Date.now() / 1000), secret = WHSEC, id } = {}) {
  const evt = { id: id ?? `evt_${TAG}_${state.eventIds.length}_${Math.random().toString(36).slice(2, 8)}`, object: "event", type, created, data: { object } };
  state.eventIds.push(evt.id);
  const body = JSON.stringify(evt);
  const sig = createHmac("sha256", secret).update(`${sigTime}.${body}`).digest("hex");
  return { body, header: `t=${sigTime},v1=${sig}`, id: evt.id };
}

async function main() {
  const browser = await chromium.launch();
  const page = await (await browser.newContext({ viewport: { width: 390, height: 844 } })).newPage();
  const api = (url, opts) => page.request.fetch(`${BASE}${url}`, opts);

  // ---- sign-up form validation and bot protection (API)
  const anon = await browser.newContext();
  const good = { companyName: `${TAG} Security`, abn: ABN, state: "NSW", timezone: "Australia/Sydney", ownerName: "Sam Owner", email: EMAIL, password: PASSWORD, acceptTerms: true, website: "" };
  let r = await anon.request.post(`${BASE}/api/signup`, { data: { ...good, abn: "51 824 753 557" } });
  check("sign-up refuses an ABN with a bad check digit", r.status() === 400 && (await json(r))?.details?.field === "abn");
  r = await anon.request.post(`${BASE}/api/signup`, { data: { ...good, password: "short" } });
  check("sign-up refuses a short password", r.status() === 400);
  r = await anon.request.post(`${BASE}/api/signup`, { data: { ...good, email: SEEDED.email } });
  check("sign-up refuses an email that already signs in", r.status() === 409);
  r = await anon.request.post(`${BASE}/api/signup`, { data: { ...good, email: BOT_EMAIL, website: "http://spam.example" } });
  const botAdmin = await prisma.adminUser.findUnique({ where: { email: BOT_EMAIL } });
  check("the honeypot gets a normal answer but creates nothing", r.status() === 201 && !botAdmin);

  // ---- sign up in the browser (390px wide)
  await page.goto(`${BASE}/signup`);
  await page.fill("#companyName", good.companyName);
  await page.fill("#abn", ABN);
  await page.selectOption("#state", "NSW");
  await page.fill("#ownerName", good.ownerName);
  await page.fill("#email", EMAIL);
  await page.fill("#password", PASSWORD);
  await page.check("#acceptTerms");
  await page.click("button[type=submit]");
  await page.getByRole("heading", { name: "Check your email" }).waitFor({ timeout: 15_000 });
  check("sign-up shows check your email", true);
  check("no dev hint in production", (await page.getByText("Development only").count()) === 0);
  const noScroll = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
  check("sign-up page fits a 390px screen", noScroll);

  const admin = await prisma.adminUser.findUnique({ where: { email: EMAIL }, include: { company: { include: { subscription: true, settings: true } } } });
  state.companyId = admin?.companyId ?? null;
  const settings = Object.fromEntries((admin?.company.settings ?? []).map((s) => [s.key, s.value]));
  check("creates an unverified owner", admin?.role === "OWNER" && admin.emailVerifiedAt === null);
  check("creates a trial subscription", admin?.company.subscription?.status === "TRIALING" && admin.company.subscription.trialEndsAt > new Date(Date.now() + 13 * 86_400_000));
  check("stores default settings", settings.timezone === "Australia/Sydney" && settings.home_state === "NSW" && settings.module_security === "true" && settings.company_abn === "51824753556");

  // ---- sign-in waits for email confirmation
  const pre = await browser.newContext();
  const prePage = await pre.newPage();
  await prePage.goto(`${BASE}/login`);
  await prePage.fill("#email", EMAIL);
  await prePage.fill("#password", PASSWORD);
  await prePage.click("button[type=submit]");
  await prePage.getByText("Confirm your email first").waitFor({ timeout: 10_000 }).then(() => check("unverified owner can't sign in yet", true), () => check("unverified owner can't sign in yet", false));

  const mail = await prisma.emailLog.findFirst({ where: { companyId: state.companyId, toEmail: EMAIL }, orderBy: { createdAt: "desc" } });
  check("verification email is logged (no provider configured)", mail?.status === "NOT_CONFIGURED" && /\/signup\/verify\?token=/.test(mail.link ?? ""));
  check("verification email names the company", mail?.subject.includes(good.companyName));
  const token = new URL(mail.link).searchParams.get("token");
  await page.goto(`${BASE}/signup/verify?token=${token}`);
  await page.getByRole("heading", { name: "Email confirmed" }).waitFor({ timeout: 10_000 });
  check("verification link confirms the email", Boolean((await prisma.adminUser.findUnique({ where: { email: EMAIL } }))?.emailVerifiedAt));
  r = await anon.request.post(`${BASE}/api/signup/verify`, { data: { token: "x".repeat(40) } });
  check("a made-up token is refused", r.status() === 400);

  // ---- sign in → welcome checklist
  await page.getByRole("link", { name: "Sign in" }).click();
  await page.waitForURL(/\/login/);
  await page.fill("#email", EMAIL);
  await page.fill("#password", PASSWORD);
  await page.click("button[type=submit]");
  await page.waitForURL(/\/welcome/, { timeout: 20_000 });
  await page.locator("[data-step=location]").waitFor();
  check("first sign-in lands on the welcome checklist", true);
  check("location step starts not done", (await page.getAttribute("[data-step=location]", "data-done")) === "false");
  await page.screenshot({ path: `${SHOTS}/e2e-saas-welcome.png`, fullPage: true });

  r = await api(`/api/sites`, { method: "POST", data: { name: `${TAG} HQ`, address: "1 George St, Sydney NSW", latitude: -33.8688, longitude: 151.2093 } });
  check("adds a location", r.status() === 201);
  await page.reload();
  await page.locator("[data-step=location][data-done=true]").waitFor({ timeout: 10_000 }).then(() => check("welcome checklist progresses after adding a location", true), () => check("welcome checklist progresses after adding a location", false));

  await page.goto(`${BASE}/dashboard`);
  await page.locator("[data-banner=setup]").waitFor({ timeout: 10_000 }).then(() => check("setup banner shows on the console", true), () => check("setup banner shows on the console", false));

  // ---- branding: the company logo appears top-left
  await prisma.setting.create({ data: { companyId: state.companyId, key: "invoice_logo", value: LOGO } });
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(`${BASE}/dashboard`);
  const logoOk = await page.locator("aside [data-testid=company-logo]").evaluate((img) => img.complete && img.naturalWidth > 0).catch(() => false);
  check("company logo shows in the console sidebar", logoOk);
  await page.setViewportSize({ width: 390, height: 844 });

  // ---- plan limit: a small negotiated limit of 2 employees
  await prisma.subscription.update({ where: { companyId: state.companyId }, data: { maxEmployeesOverride: 2 } });
  await sleep(16_000); // entitlements are cached for 15 seconds per server
  const mkGuard = (i) => api(`/api/guards`, { method: "POST", data: { firstName: "Test", lastName: `${TAG}-${i}`, phone: PHONES[i] } });
  const g1 = await mkGuard(0);
  const g2 = await mkGuard(1);
  const g3 = await mkGuard(2);
  const g3body = await json(g3);
  check("employees up to the plan limit are added", g1.status() === 201 && g2.status() === 201);
  check("the N+1th employee is refused with an upgrade link", g3.status() === 402 && /allows 2 active employees/.test(g3body?.error ?? "") && g3body?.upgradeUrl === "/billing", `${g3.status()} ${g3body?.error}`);
  r = await api(`/api/guards`, { method: "POST", data: { firstName: "Inactive", lastName: `${TAG}-x`, phone: PHONES[2], active: false } });
  const inactive = await json(r);
  check("an inactive employee can still be added", r.status() === 201);
  r = await api(`/api/guards/${inactive?.id}`, { method: "PATCH", data: { active: true } });
  check("activating them beyond the limit is refused", r.status() === 402);

  // ---- Stripe webhooks
  const hook = (e) => anon.request.post(`${BASE}/api/billing/webhook`, { headers: { "stripe-signature": e.header, "content-type": "application/json" }, data: e.body });
  const companyId = state.companyId;
  const subId = `sub_${TAG}`;
  const cusId = `cus_${TAG}`;
  let e = signedEvent("checkout.session.completed", { object: "checkout.session", mode: "subscription", client_reference_id: companyId, customer: cusId, subscription: subId });
  r = await hook({ ...e, header: e.header.replace(/v1=[0-9a-f]{4}/, "v1=0000") });
  check("webhook refuses a bad signature", r.status() === 400);
  r = await hook(signedEvent("checkout.session.completed", { object: "checkout.session", mode: "subscription", client_reference_id: companyId, customer: cusId, subscription: subId }, { sigTime: Math.floor(Date.now() / 1000) - 600 }));
  check("webhook refuses a signature older than the tolerance", r.status() === 400);
  r = await hook(e);
  check("checkout.session.completed links the Stripe subscription", r.ok() && (await prisma.subscription.findUnique({ where: { companyId } }))?.stripeSubscriptionId === subId);

  const tenDaysAgo = Math.floor(Date.now() / 1000) - 10 * 86_400;
  const subObj = (status) => ({ id: subId, object: "subscription", customer: cusId, status, cancel_at_period_end: false, metadata: { companyId }, items: { data: [{ price: { id: PRICE_PRO }, quantity: 2, current_period_end: Math.floor(Date.now() / 1000) + 20 * 86_400 }] } });
  e = signedEvent("customer.subscription.updated", subObj("active"), { created: tenDaysAgo });
  r = await hook(e);
  let s = await prisma.subscription.findUnique({ where: { companyId } });
  check("subscription.updated moves the status to ACTIVE", r.ok() && s?.status === "ACTIVE" && s.plan === "PROFESSIONAL" && s.seats === 2);
  r = await hook(e);
  check("replaying the same event is recognised as a duplicate", r.ok() && (await json(r))?.result === "duplicate");

  // A payment that failed eight days ago: past the 7-day grace.
  r = await hook(signedEvent("invoice.payment_failed", { object: "invoice", subscription: subId }, { created: Math.floor(Date.now() / 1000) - 8 * 86_400 }));
  s = await prisma.subscription.findUnique({ where: { companyId } });
  check("invoice.payment_failed moves the status to PAST_DUE", r.ok() && s?.status === "PAST_DUE" && s.pastDueAt < new Date(Date.now() - 7 * 86_400_000));
  r = await hook(signedEvent("customer.subscription.updated", subObj("active"), { created: tenDaysAgo - 60 }));
  check("an older, out-of-order event doesn't undo PAST_DUE", r.ok() && (await prisma.subscription.findUnique({ where: { companyId } }))?.status === "PAST_DUE");

  // ---- read-only mode
  r = await api(`/api/sites`, { method: "POST", data: { name: `${TAG} Second`, address: "2 George St, Sydney NSW" } });
  const ro = await json(r);
  check("read-only mode refuses writes", r.status() === 402 && ro?.readOnly === true, `${r.status()}`);
  r = await api(`/api/guards/${inactive?.id}`, { method: "PATCH", data: { notes: "x" } });
  check("read-only mode refuses edits", r.status() === 402);
  check("read-only mode still allows reads", (await api(`/api/sites`)).ok() && (await api(`/api/guards`)).ok() && (await api(`/api/pay-runs`).then((x) => x.status() !== 402)));
  check("owners can still reach billing", (await api(`/api/billing`)).ok());
  r = await api(`/api/billing/portal`, { method: "POST" });
  check("billing actions aren't blocked by read-only mode", r.status() !== 402, `${r.status()}`);
  await page.goto(`${BASE}/dashboard`);
  await page.locator("[data-banner=billing]").waitFor({ timeout: 10_000 }).then(() => check("read-only banner explains how to pay", true), () => check("read-only banner explains how to pay", false));
  check("banner text mentions read-only", /read-only/.test((await page.locator("[data-banner=billing]").textContent().catch(() => "")) ?? ""));
  await page.screenshot({ path: `${SHOTS}/e2e-saas-readonly.png`, fullPage: true });
  await page.goto(`${BASE}/billing`);
  await page.getByRole("heading", { name: "Current plan" }).waitFor({ timeout: 10_000 });
  check("billing page shows prices as Set in Stripe when Stripe can't be reached", (await page.getByText("Set in Stripe").count()) === 3);
  await page.screenshot({ path: `${SHOTS}/e2e-saas-billing.png`, fullPage: true });

  // ---- paying restores access
  r = await hook(signedEvent("invoice.paid", { object: "invoice", subscription: subId }));
  check("invoice.paid clears PAST_DUE", r.ok() && (await prisma.subscription.findUnique({ where: { companyId } }))?.status === "ACTIVE");
  r = await api(`/api/sites`, { method: "POST", data: { name: `${TAG} Second`, address: "2 George St, Sydney NSW" } });
  check("writes work again once paid", r.status() === 201);

  // ---- feature gating (Starter has no inspections or client portal)
  await hook(signedEvent("customer.subscription.updated", { ...subObj("active"), items: { data: [{ price: { id: process.env.STRIPE_PRICE_STARTER || "price_e2e_starter" }, quantity: 2 }] } }));
  r = await api(`/api/inspection-templates`, { method: "POST", data: { name: "Site check", items: [] } });
  check("a feature outside the plan is refused with an upgrade message", r.status() === 402 && /isn't included in your Starter plan/.test((await json(r))?.error ?? ""));

  // ---- the seeded company is unaffected
  const seeded = await browser.newContext();
  const sp = await seeded.newPage();
  await sp.goto(`${BASE}/login`);
  await sp.fill("#email", SEEDED.email);
  await sp.fill("#password", SEEDED.password);
  await sp.click("button[type=submit]");
  await sp.waitForURL(/\/dashboard/, { timeout: 20_000 });
  const st = await json(await sp.request.get(`${BASE}/api/billing/status`));
  check("seeded company is grandfathered and not read-only", st && st.readOnly === false && st.status === "ACTIVE" && st.plan === "Enterprise");
  r = await sp.request.post(`${BASE}/api/sites`, { data: { name: `${TAG} seeded check`, address: "1 Test St, Melbourne VIC" } });
  const seededSite = await json(r);
  if (seededSite?.id) state.seededSiteIds.push(seededSite.id);
  check("seeded company can still write", r.status() === 201);
  check("seeded company sees no setup or billing banner", (await sp.locator("[data-testid=account-banners]").count()) === 0);

  await browser.close();
}

main()
  .catch((e) => { console.error(e); results.push({ name: "script error", ok: false }); })
  .finally(async () => {
    await cleanup().catch((e) => { console.error("cleanup failed", e); results.push({ name: "cleanup", ok: false }); });
    const left = await prisma.company.count({ where: { slug: { startsWith: TAG } } }) + await prisma.adminUser.count({ where: { email: { in: [EMAIL, BOT_EMAIL] } } })
      + await prisma.site.count({ where: { name: { startsWith: TAG } } }) + await prisma.stripeEvent.count({ where: { id: { contains: TAG } } });
    check("cleanup removed everything the test created", left === 0, `${left} left`);
    await prisma.$disconnect();
    const failed = results.filter((x) => !x.ok).length;
    console.log(`\n${results.length - failed} passed, ${failed} failed`);
    process.exit(failed ? 1 : 0);
  });
