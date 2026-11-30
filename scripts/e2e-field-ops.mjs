// End-to-end check of field operations against a running production build:
// post orders gating clock-in, welfare check escalation (time travel through
// stored timestamps), panic alert and acknowledgement (also sent offline),
// occurrence book with handover and the client portal view, visitors and
// roll-call, key issue and return, a form with a signature submitted offline
// and replayed once, the service report section and cross-company refusals.
// Everything is created in the seeded co_auswide company (plus a throwaway
// second company) and removed at the end; changed settings are restored.
//
//   NEXTAUTH_URL=http://localhost:4300 npx next start -p 4300 > server.log 2>&1 &
//   BASE_URL=http://localhost:4300 SERVER_LOG=server.log node scripts/e2e-field-ops.mjs
//
// Needs Playwright (PLAYWRIGHT_DIR, default the global install) and the
// server's log, where mock SMS sign-in codes are printed.
import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";
import bcrypt from "bcryptjs";
import { PrismaClient } from "@prisma/client";

const require = createRequire(path.join(process.env.PLAYWRIGHT_DIR || "/opt/node-tools/node_modules", "noop.js"));
const { chromium } = require("playwright");

const BASE = process.env.BASE_URL || "http://localhost:4300";
const LOG = process.env.SERVER_LOG;
const SHOTS = process.env.SHOT_DIR || "/tmp";
const COMPANY = "co_auswide";
const ADMIN = { email: "info@auswidesecurityexperts.com.au", password: "Auswide@2016" };
const TAG = `E2E-FO-${Date.now().toString(36)}`;
const tag = TAG.toLowerCase();
const PHONES = ["+61491570921", "+61491570922", "+61491570923"];
const SAFETY_PHONE = "+61491570929";
const CLIENT_PW = "Fieldops#2026";
const SETTING_KEYS = ["welfare_default_mins", "welfare_remind_mins", "welfare_escalate_mins", "safety_alert_phones", "client_portal_show_dar", "client_portal_show_visitors", "client_portal_show_names", "service_report_include_dar", "module_security"];
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");
const H = 3_600_000;
const MIN = 60_000;
const START = new Date();
if (!LOG) throw new Error("Set SERVER_LOG to the server's log file.");

const prisma = new PrismaClient();
const results = [];
function check(name, ok, detail = "") {
  results.push({ name, ok: Boolean(ok) });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  — ${detail}` : ""}`);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function json(res) { try { return await res.json(); } catch { return null; } }
async function csrf(ctx) { return (await json(await ctx.request.get(`${BASE}/api/auth/csrf`))).csrfToken; }
async function signIn(ctx, email, password) {
  await ctx.request.post(`${BASE}/api/auth/callback/credentials`, { form: { email, password, csrfToken: await csrf(ctx), json: "true" } });
  return (await json(await ctx.request.get(`${BASE}/api/auth/session`)))?.user ?? null;
}
const envSecret = () => process.env.CRON_SECRET || /^CRON_SECRET="?([^"\n]*)"?/m.exec(fs.readFileSync(new URL("../.env", import.meta.url), "utf8"))?.[1];
async function cron(name) {
  const r = await fetch(`${BASE}/api/cron/${name}`, { method: "POST", headers: { authorization: `Bearer ${envSecret()}` } });
  return { status: r.status, body: await json(r) };
}
async function drainJobs(timeoutMs = 15_000) {
  for (let t = Date.now(), nudged = false; Date.now() - t < timeoutMs;) {
    const pending = await prisma.job.count({ where: { companyId: COMPANY, status: { in: ["QUEUED", "RUNNING"] }, runAt: { lte: new Date() } } });
    if (!pending) return;
    if (!nudged) { nudged = true; await cron("jobs").catch(() => {}); }
    await sleep(200);
  }
}
/** Waits for the element to show (locator.isVisible doesn't wait). */
const vis = (loc, timeout = 15_000) => loc.first().waitFor({ state: "visible", timeout }).then(() => true, () => false);
const hid = (loc, timeout = 10_000) => loc.first().waitFor({ state: "hidden", timeout }).then(() => true, () => false);
async function waitFor(fn, timeoutMs = 15_000) {
  for (let t = Date.now(); Date.now() - t < timeoutMs;) {
    const v = await fn();
    if (v) return v;
    await sleep(300);
  }
  return null;
}

async function codeFor(phone, sinceBytes) {
  for (let i = 0; i < 50; i++) {
    const text = fs.readFileSync(LOG).subarray(sinceBytes).toString("utf8");
    const all = [...text.matchAll(new RegExp(`-> \\${phone}\\s+(\\d{6}) is your Vigilo sign-in code`, "g"))];
    if (all.length) return all[all.length - 1][1];
    await sleep(200);
  }
  throw new Error(`no sign-in code logged for ${phone}`);
}
async function signInGuardUi(ctx, phone) {
  const page = await ctx.newPage();
  await page.goto(`${BASE}/m/login`);
  const since = fs.statSync(LOG).size;
  await page.fill("#phone", phone.replace("+61", "0"));
  await page.click("button[type=submit]");
  await page.fill("#code", await codeFor(phone, since));
  await page.click("button[type=submit]");
  await page.waitForURL((u) => u.pathname === "/m", { timeout: 20_000 });
  return page;
}
async function signInGuardApi(ctx, phone) {
  const since = fs.statSync(LOG).size;
  const r = await ctx.request.post(`${BASE}/api/m/otp`, { data: { phone } });
  if (!r.ok()) throw new Error(`otp request failed: ${r.status()}`);
  const code = await codeFor(phone, since);
  await ctx.request.post(`${BASE}/api/auth/callback/guard-otp`, { form: { phone, code, csrfToken: await csrf(ctx), json: "true" } });
  const s = await json(await ctx.request.get(`${BASE}/api/auth/session`));
  if (s?.user?.role !== "GUARD") throw new Error(`guard sign-in failed for ${phone}`);
}

const created = { guards: [], sites: [], clients: [], rosterId: null, companyX: null, settings: {} };

async function cleanup() {
  const sites = created.sites;
  const guards = created.guards;
  const shifts = created.rosterId ? (await prisma.shift.findMany({ where: { rosterId: created.rosterId }, select: { id: true } })).map((s) => s.id) : [];
  const companies = [COMPANY, created.companyX].filter(Boolean);
  const panics = await prisma.panicAlert.findMany({ where: { OR: [{ guardId: { in: guards } }, { companyId: created.companyX ?? "-" }] }, select: { incidentId: true } });
  await prisma.panicAlert.deleteMany({ where: { OR: [{ guardId: { in: guards } }, { companyId: created.companyX ?? "-" }] } });
  await prisma.incident.deleteMany({ where: { OR: [{ id: { in: panics.map((p) => p.incidentId).filter(Boolean) } }, { siteId: { in: sites } }] } });
  await prisma.welfareCheck.deleteMany({ where: { OR: [{ guardId: { in: guards } }, { siteId: { in: sites } }] } });
  await prisma.occurrenceEntry.deleteMany({ where: { siteId: { in: sites } } });
  await prisma.visitorLog.deleteMany({ where: { siteId: { in: sites } } });
  await prisma.siteAsset.deleteMany({ where: { siteId: { in: sites } } }); // loans cascade
  const orders = (await prisma.postOrder.findMany({ where: { siteId: { in: sites } }, select: { id: true } })).map((o) => o.id);
  await prisma.postOrderAck.deleteMany({ where: { postOrderId: { in: orders } } });
  await prisma.postOrder.deleteMany({ where: { id: { in: orders } } });
  const forms = (await prisma.formTemplate.findMany({ where: { companyId: { in: companies }, name: { startsWith: TAG } }, select: { id: true } })).map((f) => f.id);
  await prisma.formSubmission.deleteMany({ where: { templateId: { in: forms } } }); // files cascade
  await prisma.formTemplate.deleteMany({ where: { id: { in: forms } } });
  await prisma.siteFieldConfig.deleteMany({ where: { siteId: { in: sites } } });
  await prisma.shiftChange.deleteMany({ where: { OR: [{ rosterId: created.rosterId ?? "-" }, { shiftId: { in: shifts } }] } });
  await prisma.attendanceAlert.deleteMany({ where: { shiftId: { in: shifts } } });
  if (created.rosterId) await prisma.roster.deleteMany({ where: { id: created.rosterId } }); // shifts cascade
  if (guards.length) {
    await prisma.smsLog.deleteMany({ where: { guardId: { in: guards } } });
    await prisma.mobileSession.deleteMany({ where: { guardId: { in: guards } } });
    await prisma.guard.deleteMany({ where: { id: { in: guards } } });
  }
  await prisma.smsLog.deleteMany({ where: { toNumber: SAFETY_PHONE, receivedAt: { gte: START } } });
  await prisma.guardOtp.deleteMany({ where: { phone: { in: PHONES } } }).catch(() => {});
  // Background jobs this run queued (texts and pushes about our people and records).
  const ids = [...guards, ...sites];
  if (ids.length) await prisma.$executeRawUnsafe(`DELETE FROM "Job" WHERE "createdAt" >= $1 AND (${ids.map((_, i) => `payload::text LIKE $${i + 2}`).join(" OR ")} OR "dedupeKey" LIKE ANY($${ids.length + 2}) OR payload::text LIKE $${ids.length + 3})`, START, ...ids.map((x) => `%${x}%`), ["welfare-%", "panic:%", "form:%"], `%${TAG}%`).catch((e) => console.error("job cleanup", e.message));
  await prisma.clientUser.deleteMany({ where: { clientId: { in: created.clients } } });
  await prisma.site.deleteMany({ where: { id: { in: sites } } });
  await prisma.client.deleteMany({ where: { id: { in: created.clients } } });
  if (created.companyX) {
    await prisma.setting.deleteMany({ where: { companyId: created.companyX } });
    await prisma.company.deleteMany({ where: { id: created.companyX } });
  }
  for (const [key, value] of Object.entries(created.settings)) {
    if (value === null) await prisma.setting.deleteMany({ where: { companyId: COMPANY, key } });
    else await prisma.setting.upsert({ where: { companyId_key: { companyId: COMPANY, key } }, update: { value }, create: { companyId: COMPANY, key, value } });
  }
}

async function main() {
  // ---- setup
  for (const key of SETTING_KEYS) created.settings[key] = (await prisma.setting.findUnique({ where: { companyId_key: { companyId: COMPANY, key } } }))?.value ?? null;
  await prisma.setting.deleteMany({ where: { companyId: COMPANY, key: { in: ["module_security", "client_portal_show_names", "client_portal_show_dar", "client_portal_show_visitors", "service_report_include_dar", "welfare_default_mins"] } } });
  const client = await prisma.client.create({ data: { companyId: COMPANY, name: `${TAG} Harbour Pty Ltd` } });
  created.clients.push(client.id);
  const site = await prisma.site.create({ data: { companyId: COMPANY, clientId: client.id, name: `${TAG} Harbour Warehouse`, address: "5 Dock Rd, Port Melbourne VIC" } });
  const other = await prisma.site.create({ data: { companyId: COMPANY, name: `${TAG} Unrelated Depot`, address: "9 Other St, Melbourne VIC" } });
  created.sites.push(site.id, other.id);
  const clientUser = await prisma.clientUser.create({ data: { companyId: COMPANY, clientId: client.id, email: `${tag}@client.test`, name: "Harbour Facilities", passwordHash: await bcrypt.hash(CLIENT_PW, 10) } });
  const companyX = await prisma.company.create({ data: { id: `${tag}-x`, name: `${TAG} Other Co`, slug: `${tag}-x` } });
  created.companyX = companyX.id;
  const xSite = await prisma.site.create({ data: { companyId: companyX.id, name: `${TAG} X site`, address: "1 X St" } });
  created.sites.push(xSite.id);
  const people = [];
  for (const [i, phone] of PHONES.entries()) {
    const g = await prisma.guard.create({ data: { companyId: COMPANY, firstName: ["Nadia", "Owen", "Priya"][i], lastName: TAG, phone } });
    created.guards.push(g.id);
    people.push(g);
  }
  const [nadia, owen, priya] = people;
  const xGuard = await prisma.guard.create({ data: { companyId: companyX.id, firstName: "Xavier", lastName: TAG, phone: "+61491570928" } });
  created.guards.push(xGuard.id);
  const now = Date.now();
  const roster = await prisma.roster.create({ data: { companyId: COMPANY, name: TAG, startDate: new Date(now - 2 * 86_400_000), endDate: new Date(now + 2 * 86_400_000), status: "PUBLISHED", publishedAt: new Date() } });
  created.rosterId = roster.id;
  let n = 0;
  const shift = (guardId, startMs, extra = {}) => prisma.shift.create({ data: { companyId: COMPANY, rosterId: roster.id, siteId: site.id, guardId, startAt: new Date(startMs), endAt: new Date(startMs + 8 * H), confirmCode: `${TAG}-${n++}`, status: "CONFIRMED", publishedAt: new Date(), ...extra } });
  const nadiaShift = await shift(nadia.id, now - 20 * MIN);
  const owenShift = await shift(owen.id, now - 2 * H, { clockInAt: new Date(now - 2 * H), workedStart: new Date(now - 2 * H) });
  const priyaShift = await shift(priya.id, now + 10 * MIN);

  const browser = await chromium.launch();
  const admin = await browser.newContext({ viewport: { width: 1360, height: 900 } });
  check("admin signs in", Boolean(await signIn(admin, ADMIN.email, ADMIN.password)));
  const A = (p, init) => admin.request.fetch(`${BASE}${p}`, init);
  const adminPage = await admin.newPage();

  // Console pages render.
  for (const [p, h] of [["/safety", "Lone worker safety"], ["/occurrence-book", "Occurrence book"], ["/visitors", "Visitors and keys"], ["/post-orders", "Post orders"], ["/forms", "Forms"]]) {
    await adminPage.goto(`${BASE}${p}`);
    check(`console page ${p} renders`, await vis(adminPage.getByRole("heading", { name: h, level: 1 }), 15_000));
  }

  // ---- 1. post orders: created in the console, acknowledged on the phone before clock-in
  await adminPage.goto(`${BASE}/post-orders`);
  await adminPage.getByRole("button", { name: "New post order" }).click();
  await adminPage.selectOption("#po-site", site.id);
  await adminPage.fill("#po-title", `${TAG} Gatehouse duties`);
  await adminPage.fill("#po-body", "# Gatehouse\n- Sign every visitor in\n- Check the **roller door** every hour\n<script>alert(1)</script>");
  await adminPage.getByRole("button", { name: "Publish" }).click();
  await adminPage.waitForURL(/\/post-orders\/[a-z0-9]+$/, { timeout: 15_000 });
  const po = await prisma.postOrder.findFirst({ where: { siteId: site.id } });
  check("post order published as version 1 from the console", po?.currentVersion === 1);
  check("post order body is rendered safely", (await vis(adminPage.locator("strong", { hasText: "roller door" }))) && (await adminPage.locator("script", { hasText: "alert(1)" }).count()) === 0 && (await vis(adminPage.getByText("<script>alert(1)</script>"))));

  const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, permissions: ["geolocation"], geolocation: { latitude: -37.8395, longitude: 144.9180, accuracy: 20 } });
  const m = await signInGuardUi(phone, nadia.phone);
  check("guard signs in on a phone (390 px)", m.url().endsWith("/m"));
  const refused = await phone.request.post(`${BASE}/api/m/shifts/${nadiaShift.id}`, { data: { action: "clock-in" } });
  const refusedBody = await json(refused);
  check("clock-in refused until the post order is acknowledged", refused.status() === 409 && refusedBody?.details?.code === "post_orders_required", refusedBody?.error);
  await m.getByTestId("read-post-orders").click();
  await m.waitForURL(/\/m\/post-orders/);
  check("phone shows the post order to acknowledge", await vis(m.getByTestId("po-pending"), 10_000));
  await m.getByTestId("po-ack").click();
  check("acknowledged on the phone", await vis(m.getByTestId("po-done"), 10_000));
  await m.goto(`${BASE}/m`);
  await m.getByRole("button", { name: "Clock in", exact: true }).click();
  const clocked = await waitFor(async () => (await prisma.shift.findUnique({ where: { id: nadiaShift.id } }))?.clockInAt);
  check("clock-in works after acknowledging", Boolean(clocked));
  check("acknowledgement recorded", (await prisma.postOrderAck.count({ where: { postOrderId: po.id, guardId: nadia.id, version: 1 } })) === 1);

  // A new version forces a fresh acknowledgement before the next clock-in.
  const ctxP = await browser.newContext();
  await signInGuardApi(ctxP, priya.phone);
  await ctxP.request.post(`${BASE}/api/m/post-orders/${po.id}`, { data: { version: 1 } });
  const v2 = await json(await A(`/api/post-orders/${po.id}`, { method: "PATCH", data: { body: "# Gatehouse\n- Sign every visitor in\n- Check the roller door every **30 minutes**", changeNote: "More frequent checks" } }));
  check("console publishes version 2", v2?.version === 2);
  const r2 = await ctxP.request.post(`${BASE}/api/m/shifts/${priyaShift.id}`, { data: { action: "clock-in" } });
  check("version 2 forces re-acknowledgement before clock-in", r2.status() === 409, (await json(r2))?.error);
  await ctxP.request.post(`${BASE}/api/m/post-orders/${po.id}`, { data: { version: 2 } });
  const r3 = await ctxP.request.post(`${BASE}/api/m/shifts/${priyaShift.id}`, { data: { action: "clock-in" } });
  check("clock-in allowed after acknowledging version 2", r3.status() === 200);
  const status = await json(await A(`/api/post-orders/${po.id}`));
  const byName = Object.fromEntries(status.staff.map((s) => [s.guardId, s]));
  check("console shows acknowledgement status per employee", byName[priya.id]?.acknowledged === true && byName[nadia.id]?.acknowledged === false && byName[owen.id]?.acknowledged === false);

  // ---- 2. welfare checks: per-location interval set in the console, missed check escalates
  await adminPage.goto(`${BASE}/safety`);
  await adminPage.getByTestId(`welfare-site-${site.name}`).selectOption("15");
  await adminPage.fill("#wphones", SAFETY_PHONE.replace("+61", "0"));
  await adminPage.getByTestId("safety-save").click();
  check("welfare interval saved for the location", await waitFor(async () => (await prisma.siteFieldConfig.findUnique({ where: { siteId: site.id } }))?.welfareIntervalMins === 15));
  // Owen clocked in 2 hours ago and never checked in: due 1 h 45 min ago.
  const cr = await cron("safety");
  check("safety job runs", cr.status === 200 && cr.body.escalated >= 1, JSON.stringify(cr.body));
  const missed = await prisma.welfareCheck.findFirst({ where: { shiftId: owenShift.id } });
  check("missed check recorded with reminder and escalation", missed?.status === "MISSED" && missed.remindedAt && missed.escalatedAt);
  await drainJobs();
  const texts = await prisma.smsLog.findMany({ where: { toNumber: { in: [SAFETY_PHONE, owen.phone] }, receivedAt: { gte: START }, body: { contains: "welfare" } } });
  check("worker reminded and safety contact alerted by text (job queue)", texts.some((t) => t.toNumber === owen.phone) && texts.some((t) => t.toNumber === SAFETY_PHONE && t.body.includes(owen.firstName)), `${texts.length} texts`);
  const again = await cron("safety");
  check("a missed check escalates only once", (await prisma.welfareCheck.count({ where: { shiftId: owenShift.id, escalatedAt: { not: null } } })) === 1 && again.status === 200);
  await adminPage.goto(`${BASE}/live`);
  check("Live operations shows the missed check on the safety board", await vis(adminPage.getByTestId("missed-row").filter({ hasText: owen.firstName }), 15_000));

  // Nadia: time travel her clock-in 20 minutes back, so her first check is overdue.
  await prisma.shift.update({ where: { id: nadiaShift.id }, data: { clockInAt: new Date(Date.now() - 20 * MIN) } });
  await m.goto(`${BASE}/m`);
  check("phone shows the welfare check-in prompt", await vis(m.getByTestId("welfare-banner"), 15_000));
  await m.getByTestId("welfare-ok").click();
  check("\"I'm OK\" records the check-in", Boolean(await waitFor(async () => prisma.welfareCheck.findFirst({ where: { shiftId: nadiaShift.id, status: "OK", checkedAt: { not: null } } }))));
  await m.reload();
  check("prompt clears after checking in", await hid(m.getByTestId("welfare-banner"), 10_000));
  await adminPage.getByTestId("missed-row").filter({ hasText: owen.firstName }).getByTestId("missed-resolve").click();
  await adminPage.locator("textarea").last().fill("Called Owen, phone was flat, all OK");
  await adminPage.getByRole("dialog").getByRole("button", { name: "Save" }).click();
  check("missed check followed up from the board", Boolean(await waitFor(async () => (await prisma.welfareCheck.findUnique({ where: { id: missed.id } }))?.resolvedAt)));

  // ---- 3. panic alert: phone → board → acknowledge → phone sees it; offline press retried
  await m.getByTestId("panic-button").click();
  await m.locator("textarea").fill("Man with a crowbar at the gate");
  await m.getByTestId("panic-send").click();
  const panic = await waitFor(async () => prisma.panicAlert.findFirst({ where: { guardId: nadia.id } }));
  check("panic alert raised with location", panic?.status === "ACTIVE" && panic.lat != null && panic.siteId === site.id);
  const inc = panic?.incidentId ? await prisma.incident.findUnique({ where: { id: panic.incidentId } }) : null;
  check("panic creates a critical incident", inc?.severity === "CRITICAL" && inc.narrative.includes("crowbar"));
  await drainJobs();
  check("panic texted to the safety contact", (await prisma.smsLog.count({ where: { toNumber: SAFETY_PHONE, receivedAt: { gte: START }, body: { contains: "PANIC" } } })) >= 1);
  await m.screenshot({ path: `${SHOTS}/fo-panic-phone.png` });
  await adminPage.goto(`${BASE}/live`);
  const row = adminPage.getByTestId("panic-row").filter({ hasText: nadia.firstName });
  check("panic shows on Live operations", await vis(row));
  await row.getByTestId("panic-ack").click();
  check("manager acknowledges the panic", Boolean(await waitFor(async () => (await prisma.panicAlert.findUnique({ where: { id: panic.id } }))?.status === "ACKNOWLEDGED")));
  await m.keyboard.press("Escape");
  await m.reload();
  await m.getByTestId("panic-button").click();
  check("phone shows help is on the way", await vis(m.getByRole("heading", { name: "Help is on the way" }), 10_000));
  await m.keyboard.press("Escape");
  await row.getByTestId("panic-resolve").click();
  await adminPage.locator("textarea").last().fill("Police attended, Nadia safe");
  await adminPage.getByRole("dialog").getByRole("button", { name: "Resolve" }).click();
  check("panic resolved", Boolean(await waitFor(async () => (await prisma.panicAlert.findUnique({ where: { id: panic.id } }))?.status === "RESOLVED")));
  // Offline press: saved on the phone, sent when the connection returns.
  await m.reload();
  await m.waitForLoadState("networkidle");
  await phone.setOffline(true);
  await m.getByTestId("panic-button").click();
  await m.getByTestId("panic-send").click();
  check("offline panic is kept on the phone", await vis(m.getByTestId("panic-state").filter({ hasText: "Saved on this phone" }), 10_000));
  await phone.setOffline(false);
  const second = await waitFor(async () => prisma.panicAlert.findFirst({ where: { guardId: nadia.id, id: { not: panic.id } } }), 20_000);
  check("offline panic is sent once the phone is back online", Boolean(second) && (await prisma.panicAlert.count({ where: { guardId: nadia.id } })) === 2);
  await A(`/api/safety/panics/${second?.id}`, { method: "POST", data: { action: "resolve", note: "Test" } });
  await m.keyboard.press("Escape");

  // ---- 4. occurrence book: handover from Owen, Nadia's entry with a photo, client portal
  const ctxO = await browser.newContext();
  await signInGuardApi(ctxO, owen.phone);
  const ho = await ctxO.request.post(`${BASE}/api/m/site/log`, { data: { siteId: site.id, category: "HANDOVER", text: `${TAG} Side gate latch is broken, check it each round.` } });
  check("guard leaves a handover note", ho.status() === 201);
  await m.goto(`${BASE}/m/site?site=${site.id}`);
  await m.getByTestId("tile-log").click();
  check("next guard sees the handover note", await vis(m.getByTestId("handover").filter({ hasText: "Side gate latch" }), 10_000));
  await m.getByTestId("log-category").selectOption("DELIVERY");
  await m.getByTestId("log-text").fill(`${TAG} Pallet of printer paper delivered to dock 2, signed by N.`);
  await m.getByTestId("log-photo").setInputFiles({ name: "dock.png", mimeType: "image/png", buffer: PNG });
  await m.getByRole("button", { name: "Add entry" }).click();
  const entry = await waitFor(async () => prisma.occurrenceEntry.findFirst({ where: { siteId: site.id, category: "DELIVERY" }, include: { photo: { select: { mime: true } } } }));
  check("entry with photo saved from the phone", entry?.guardId === nadia.id && entry.photo?.mime === "image/jpeg");
  await adminPage.goto(`${BASE}/occurrence-book`);
  const occRow = adminPage.getByTestId("occurrence-list").locator("li", { hasText: "Pallet of printer paper" });
  check("entry listed in the console occurrence book", await vis(occRow));
  await occRow.getByTestId("review").click();
  check("supervisor marks it reviewed", Boolean(await waitFor(async () => (await prisma.occurrenceEntry.findUnique({ where: { id: entry.id } }))?.reviewedAt)));
  const internal = await A("/api/occurrence", { method: "POST", data: { siteId: site.id, category: "OTHER", text: `${TAG} Internal: guard counselling note`, clientVisible: false } });
  check("office adds an internal entry", internal.status() === 201);

  const clientCtx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  check("client portal user signs in", (await signIn(clientCtx, clientUser.email, CLIENT_PW))?.role === "CLIENT");
  const cp = await clientCtx.newPage();
  await cp.goto(`${BASE}/client/activity`);
  const act = cp.getByTestId("activity-row").filter({ hasText: "Pallet of printer paper" });
  check("client portal shows the DAR entry", await vis(act));
  check("guard name hidden from the client by default", (await act.textContent()).includes("Guard") && !(await act.textContent()).includes(nadia.firstName));
  check("internal entries are not shown to the client", (await cp.getByText("guard counselling note").count()) === 0);
  await prisma.setting.upsert({ where: { companyId_key: { companyId: COMPANY, key: "client_portal_show_names" } }, update: { value: "true" }, create: { companyId: COMPANY, key: "client_portal_show_names", value: "true" } });
  const named = await json(await clientCtx.request.get(`${BASE}/api/client/activity`));
  check("guard name shown once the company allows it", named.entries.some((e) => e.author === `${nadia.firstName} ${TAG}`));

  // ---- 5. visitors: sign in on the phone, roll-call in the console, client log when shared
  await m.goto(`${BASE}/m/site/visitors?site=${site.id}`);
  for (const [name, co] of [["Vera Visitor", "Acme Electrical"], ["Carl Courier", "FastFreight"]]) {
    await m.getByTestId("v-open").click();
    await m.getByTestId("v-name").fill(`${name} ${TAG}`);
    await m.getByTestId("v-company").fill(co);
    await m.getByTestId("v-host").fill("Dock manager");
    await m.getByTestId("v-badge").fill(name[0] + "7");
    await m.getByTestId("v-sign-in").click();
    await m.getByTestId("on-site").getByText(`${name} ${TAG}`).waitFor({ timeout: 10_000 });
  }
  check("two visitors on site on the phone", (await m.getByTestId("on-site-count").textContent()) === "2");
  await m.getByTestId(`v-out-Carl Courier ${TAG}`).click();
  check("visitor signed out", Boolean(await waitFor(async () => (await prisma.visitorLog.findFirst({ where: { siteId: site.id, name: { startsWith: "Carl" } } }))?.signedOutAt)));
  await adminPage.goto(`${BASE}/visitors`);
  await adminPage.selectOption('select[aria-label="Location"]', site.id);
  check("console roll-call shows who is still on site", await waitFor(async () => (await adminPage.getByTestId("roll-call-total").textContent().catch(() => "")) === "1") && await adminPage.getByTestId("roll-call").getByText(`Vera Visitor ${TAG}`).isVisible());
  check("client can't see the visitor log until it's shared", (await clientCtx.request.get(`${BASE}/api/client/visitors`)).status() === 404);
  await A("/api/field-ops/settings", { method: "PATCH", data: { settings: { client_portal_show_visitors: true } } });
  await cp.goto(`${BASE}/client/visitors`);
  check("client sees visitors at their location once shared", await vis(cp.getByTestId("client-visitors").getByText(`Vera Visitor ${TAG}`), 10_000));

  // ---- 6. keys: added in the console, issued and returned on the phone, overdue flagged
  const asset = await json(await A("/api/assets", { method: "POST", data: { siteId: site.id, kind: "KEY", label: `${TAG} Dock key`, identifier: "K-14" } }));
  await m.goto(`${BASE}/m/site/keys?site=${site.id}`);
  await m.getByTestId(`issue-${TAG} Dock key`).click();
  await m.getByTestId("issue-name").fill("Sam Contractor");
  await m.getByTestId("issue-confirm").click();
  const loan = await waitFor(async () => prisma.assetLoan.findFirst({ where: { assetId: asset.id, returnedAt: null } }));
  check("key issued from the phone", loan?.issuedTo === "Sam Contractor");
  const twice = await A(`/api/assets/${asset.id}`, { method: "PATCH", data: { action: "issue", issuedTo: "Someone else" } });
  check("an issued key can't be issued again", twice.status() === 409);
  await prisma.assetLoan.update({ where: { id: loan.id }, data: { dueBackAt: new Date(Date.now() - 5 * MIN) } });
  const list = await json(await A(`/api/assets?siteId=${site.id}`));
  check("overdue return flagged", list.assets.find((a) => a.id === asset.id)?.state === "OVERDUE");
  await m.reload();
  await m.getByTestId(`return-${TAG} Dock key`).click();
  check("key returned from the phone", Boolean(await waitFor(async () => (await prisma.assetLoan.findUnique({ where: { id: loan.id } }))?.returnedAt)));

  // ---- 7. forms: built in the console, filled with a signature offline, replayed once
  await adminPage.goto(`${BASE}/forms/new`);
  await adminPage.getByTestId("form-name").fill(`${TAG} Vehicle pre-start`);
  await adminPage.getByTestId("field-label-0").fill("Tyres and lights OK");
  await adminPage.getByTestId("add-text").click();
  await adminPage.getByTestId("field-label-1").fill("Vehicle registration");
  await adminPage.getByTestId("add-signature").click();
  await adminPage.getByTestId("field-label-2").fill("Driver signature");
  await adminPage.getByTestId("field-2").getByText("Required").click();
  await adminPage.getByTestId("form-report").check();
  await adminPage.getByTestId("form-save").click();
  const tpl = await waitFor(async () => prisma.formTemplate.findFirst({ where: { companyId: COMPANY, name: `${TAG} Vehicle pre-start` } }));
  check("form built in the console", Array.isArray(tpl?.fields) && tpl.fields.length === 3 && tpl.fields[2].type === "signature" && tpl.fields[2].required);

  await m.goto(`${BASE}/m/forms?site=${site.id}`);
  await m.getByTestId(`form-${TAG} Vehicle pre-start`).click();
  const fields = tpl.fields;
  await m.getByTestId(`f-${fields[0].id}-yes`).click();
  await m.locator(`#f-${fields[1].id}`).fill("1ABC234");
  await m.getByTestId("form-submit").click();
  check("phone refuses a form without the required signature", await vis(m.getByTestId("form-problem"), 5_000));
  const pad = m.getByTestId(`f-${fields[2].id}-pad`);
  const box = await pad.boundingBox();
  await m.mouse.move(box.x + 20, box.y + 60);
  await m.mouse.down();
  for (const [dx, dy] of [[60, -30], [120, 30], [180, -20], [240, 25]]) await m.mouse.move(box.x + dx, box.y + 60 + dy, { steps: 5 });
  await m.mouse.up();
  await phone.setOffline(true);
  await m.getByTestId("form-submit").click();
  check("form saved on the phone while offline", await vis(m.getByTestId("form-saved-offline"), 10_000));
  check("one form waiting in the phone's queue", await m.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith("vigilo.field-queue.")).map((k) => JSON.parse(localStorage.getItem(k) || "[]")).flat().filter((q) => q.kind === "form").length) === 1);
  check("nothing reached the server while offline", (await prisma.formSubmission.count({ where: { templateId: tpl.id } })) === 0);
  await phone.setOffline(false);
  const sub = await waitFor(async () => prisma.formSubmission.findFirst({ where: { templateId: tpl.id }, include: { files: true } }), 40_000);
  check("form sent once back online", Boolean(sub) && sub.recordedOffline === true);
  check("signature stored as a PNG", sub?.files.some((f) => f.kind === "SIGNATURE" && f.mime === "image/png" && f.size > 100));
  // The same submission replayed (e.g. a second phone tab) is applied once.
  const replay = await phone.request.post(`${BASE}/api/m/forms`, { data: { clientOpId: sub.clientOpId, templateId: tpl.id, siteId: site.id, answers: { [fields[0].id]: true, [fields[1].id]: "1ABC234", [fields[2].id]: `data:image/png;base64,${PNG.toString("base64")}` } } });
  check("replay of the same op id is a duplicate", replay.status() === 200 && (await json(replay))?.duplicate === true && (await prisma.formSubmission.count({ where: { templateId: tpl.id } })) === 1);
  await adminPage.goto(`${BASE}/forms`);
  await adminPage.getByRole("tab", { name: "Submissions" }).click();
  await adminPage.getByTestId("sub-search").fill("1abc234");
  await adminPage.locator("tbody td", { hasText: `${TAG} Vehicle pre-start` }).first().click();
  check("console shows the submission with the signature", await vis(adminPage.getByTestId("file-signature"), 10_000));
  const csv = await A(`/api/form-submissions?formId=${tpl.id}&format=csv`);
  check("submissions export as CSV", (await csv.text()).includes("1ABC234"));

  // ---- 8. service report includes the activity log and the attached form
  const ymd = (d) => d.toISOString().slice(0, 10);
  const rep = await json(await A(`/api/service-reports?clientId=${client.id}&from=${ymd(new Date(Date.now() - 86_400_000))}&to=${ymd(new Date(Date.now() + 86_400_000))}`));
  check("service report has the occurrence book section", rep?.fieldOps?.activity?.rows.some((r) => r.text.includes("Pallet of printer paper")) && !rep.fieldOps.activity.rows.some((r) => r.text.includes("counselling")));
  check("service report lists the attached form", rep?.fieldOps?.forms.some((f) => f.form === `${TAG} Vehicle pre-start`));

  // ---- 9. cross-company refusals
  const xPanic = await prisma.panicAlert.create({ data: { companyId: companyX.id, guardId: xGuard.id, siteId: xSite.id, triggeredAt: new Date() } });
  const xOrder = await prisma.postOrder.create({ data: { companyId: companyX.id, siteId: xSite.id, title: `${TAG} X orders`, currentVersion: 1, versions: { create: { companyId: companyX.id, version: 1, body: "X only", publishedBy: "X" } } } });
  const xForm = await prisma.formTemplate.create({ data: { companyId: companyX.id, name: `${TAG} X form`, fields: [{ id: "q", type: "text", label: "Q", required: false }] } });
  const xEntry = await prisma.occurrenceEntry.create({ data: { companyId: companyX.id, siteId: xSite.id, authorName: "X", category: "OTHER", text: `${TAG} X entry`, occurredAt: new Date() } });
  const xVisitor = await prisma.visitorLog.create({ data: { companyId: companyX.id, siteId: xSite.id, name: "X visitor", signedInAt: new Date(), signedInBy: "X" } });
  const xAsset = await prisma.siteAsset.create({ data: { companyId: companyX.id, siteId: xSite.id, kind: "KEY", label: "X key" } });
  const refusals = await Promise.all([
    A(`/api/safety/panics/${xPanic.id}`, { method: "POST", data: { action: "acknowledge" } }),
    A(`/api/post-orders/${xOrder.id}`),
    A(`/api/forms/${xForm.id}`, { method: "PATCH", data: { name: "mine" } }),
    A(`/api/occurrence/${xEntry.id}`, { method: "PATCH", data: { reviewed: true } }),
    A(`/api/visitors/${xVisitor.id}`, { method: "PATCH", data: { action: "sign-out" } }),
    A(`/api/assets/${xAsset.id}`, { method: "PATCH", data: { action: "return" } }),
    A("/api/occurrence", { method: "POST", data: { siteId: xSite.id, category: "OTHER", text: "into X" } }),
  ]);
  check("console refuses another company's records (404)", refusals.every((r) => r.status() === 404), refusals.map((r) => r.status()).join(","));
  const gRefusals = await Promise.all([
    phone.request.get(`${BASE}/api/m/site/log?siteId=${xSite.id}`),
    phone.request.post(`${BASE}/api/m/post-orders/${xOrder.id}`, { data: { version: 1 } }),
    phone.request.post(`${BASE}/api/m/forms`, { data: { templateId: xForm.id, answers: { q: "x" } } }),
    phone.request.post(`${BASE}/api/m/site/visitors/${xVisitor.id}`, { data: {} }),
    phone.request.post(`${BASE}/api/m/site/keys/${xAsset.id}`, { data: { action: "return" } }),
    phone.request.get(`${BASE}/api/m/site/log?siteId=${other.id}`), // same company, not rostered there
  ]);
  check("staff app refuses other companies' and unrostered locations (404)", gRefusals.every((r) => r.status() === 404), gRefusals.map((r) => r.status()).join(","));
  check("guard can't use console safety endpoints", (await phone.request.get(`${BASE}/api/safety/board`)).status() === 403);
  check("client can't use console endpoints", [401, 403].includes((await clientCtx.request.get(`${BASE}/api/occurrence`)).status()));
  const clientView = JSON.stringify(await json(await clientCtx.request.get(`${BASE}/api/client/activity`)));
  check("client portal never shows another company's entries", !clientView.includes("X entry"));
  await m.screenshot({ path: `${SHOTS}/fo-phone.png`, fullPage: true });

  await browser.close();
}

let failed = false;
try {
  await main();
} catch (e) {
  failed = true;
  console.error(e);
} finally {
  await cleanup().catch((e) => { failed = true; console.error("cleanup failed", e); });
  const left = await prisma.site.count({ where: { name: { startsWith: TAG } } });
  check("cleanup removed everything", left === 0);
  await prisma.$disconnect();
}
const passed = results.filter((r) => r.ok).length;
console.log(`\n${passed}/${results.length} passed`);
process.exit(failed || passed !== results.length ? 1 : 0);
