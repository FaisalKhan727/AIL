// End-to-end check of the client portal's sections, guards on site, licences,
// timesheet approval and hours queries, against a running production build.
// Creates two clients with locations, guards, licences and shifts in the
// seeded co_auswide company, plus a throwaway second company, and removes all
// of it (and restores the settings it changes) at the end.
//
//   NEXTAUTH_URL=http://localhost:4400 npx next start -p 4400 > server.log 2>&1 &
//   BASE_URL=http://localhost:4400 node scripts/e2e-client-timesheets.mjs
//
// Needs Playwright (PLAYWRIGHT_DIR, default the global install) and the
// server's CRON_SECRET (read from .env when not set).
import { createRequire } from "node:module";
import { existsSync } from "node:fs";
import path from "node:path";
import bcrypt from "bcryptjs";
import { PrismaClient } from "@prisma/client";
import { formatInTimeZone, fromZonedTime } from "date-fns-tz";

if (!process.env.CRON_SECRET && existsSync(".env")) process.loadEnvFile(".env");
const require = createRequire(path.join(process.env.PLAYWRIGHT_DIR || "/opt/node-tools/node_modules", "noop.js"));
const { chromium } = require("playwright");

const BASE = process.env.BASE_URL || "http://localhost:4400";
const SHOTS = process.env.SHOT_DIR || "/tmp";
const CRON = process.env.CRON_SECRET || "local-cron";
const TZ = "Australia/Melbourne";
const COMPANY = "co_auswide";
const ADMIN = { email: "info@auswidesecurityexperts.com.au", password: "Auswide@2016" };
const TAG = `E2E-CT-${Date.now().toString(36)}`;
const tag = TAG.toLowerCase();
const ALERT_PHONE = "+61491571990";
const PHONES = ["+61491571981", "+61491571982", "+61491571983"];
const SETTINGS = ["client_portal_sections", "client_portal_show_licence_numbers", "client_portal_show_names", "client_timesheet_auto_approve_days", "invoice_requires_client_approval", "attendance_alert_phones"];
const PRESET = ["guards", "licences", "timesheets"];
const H = 3_600_000;
const DAY = 86_400_000;
const rnd = () => 900_000 + Math.floor(Math.random() * 90_000);
const startedAt = new Date();

const prisma = new PrismaClient();
const results = [];
function check(name, ok, detail = "") {
  results.push({ name, ok: Boolean(ok) });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  — ${detail}` : ""}`);
}

const ymd = (d) => formatInTimeZone(d, TZ, "yyyy-MM-dd");
const addDays = (day, n) => new Date(Date.parse(`${day}T12:00:00Z`) + n * DAY).toISOString().slice(0, 10);
const mondayOf = (day) => addDays(day, -((new Date(`${day}T12:00:00Z`).getUTCDay() + 6) % 7));
const at = (day, hm) => fromZonedTime(`${day}T${hm}:00`, TZ);
const LAST_MON = addDays(mondayOf(ymd(new Date())), -7);

async function json(res) { try { return await res.json(); } catch { return null; } }
async function csrf(ctx) { return (await json(await ctx.request.get(`${BASE}/api/auth/csrf`))).csrfToken; }
async function signIn(ctx, email, password) {
  await ctx.request.post(`${BASE}/api/auth/callback/credentials`, { form: { email, password, csrfToken: await csrf(ctx), json: "true" } });
  return (await json(await ctx.request.get(`${BASE}/api/auth/session`)))?.user ?? null;
}
async function cron(name) {
  const r = await fetch(`${BASE}/api/cron/${name}`, { headers: { authorization: `Bearer ${CRON}` } });
  return { status: r.status, body: await r.json().catch(() => null) };
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const wide = (page) => page.evaluate(() => document.documentElement.scrollWidth);

const created = { clients: [], sites: [], guards: [], rosters: [], invoices: [], companyX: null, settings: {}, cronRunExisted: true, clientUserIds: [], shiftIds: [] };

async function cleanup() {
  // Settings first, so a failure further down never leaves the company changed.
  for (const [key, value] of Object.entries(created.settings)) {
    if (value === null) await prisma.setting.deleteMany({ where: { companyId: COMPANY, key } });
    else await prisma.setting.upsert({ where: { companyId_key: { companyId: COMPANY, key } }, update: { value }, create: { companyId: COMPANY, key, value } });
  }
  for (const id of created.rosters) await prisma.roster.deleteMany({ where: { id } }); // shifts, approvals, queries cascade
  await prisma.invoice.deleteMany({ where: { id: { in: created.invoices } } });
  if (created.guards.length) {
    await prisma.smsLog.deleteMany({ where: { guardId: { in: created.guards } } });
    await prisma.guard.deleteMany({ where: { id: { in: created.guards } } }); // licences cascade
  }
  await prisma.smsLog.deleteMany({ where: { toNumber: ALERT_PHONE, receivedAt: { gte: startedAt } } });
  await prisma.job.deleteMany({ where: { kind: "sms.send", createdAt: { gte: startedAt }, OR: [{ dedupeKey: { startsWith: "client-query:" } }, { payload: { path: ["to"], equals: ALERT_PHONE } }] } });
  const users = await prisma.clientUser.findMany({ where: { clientId: { in: created.clients } }, select: { id: true, email: true } });
  await prisma.emailLog.deleteMany({ where: { toEmail: { in: users.map((u) => u.email) } } });
  // The scheduled task ran with auto-approval on for the whole company: undo
  // anything it approved (the table is new, so nothing older is touched).
  await prisma.clientShiftApproval.deleteMany({ where: { companyId: COMPANY, createdAt: { gte: startedAt } } });
  const userIds = users.map((u) => u.id);
  await prisma.auditEvent.deleteMany({
    where: {
      companyId: COMPANY, at: { gte: startedAt },
      OR: [
        { targetId: { in: [...created.shiftIds, ...created.clients, ...userIds] } },
        { actorId: { in: userIds } },
        { action: { in: ["client_timesheet.auto_approved", "client_timesheet.approval_reset"] } },
        ...["client_portal", "invoice_requires_client_approval", "client_timesheet_auto_approve_days"].map((k) => ({ action: "settings.updated", summary: { contains: k } })),
      ],
    },
  }).catch((e) => console.error("audit cleanup", e.message));
  await prisma.site.deleteMany({ where: { id: { in: created.sites } } });
  await prisma.clientUser.deleteMany({ where: { clientId: { in: created.clients } } });
  await prisma.setting.deleteMany({ where: { companyId: COMPANY, key: { in: created.clients.map((c) => `client_portal_sections:${c}`) } } });
  await prisma.client.deleteMany({ where: { id: { in: created.clients } } });
  if (created.companyX) {
    await prisma.setting.deleteMany({ where: { companyId: created.companyX } });
    await prisma.auditEvent.deleteMany({ where: { companyId: created.companyX } });
    await prisma.company.deleteMany({ where: { id: created.companyX } });
  }
  if (!created.cronRunExisted) await prisma.cronRun.deleteMany({ where: { name: "client-timesheets" } });
}

async function setup() {
  for (const key of SETTINGS) created.settings[key] = (await prisma.setting.findUnique({ where: { companyId_key: { companyId: COMPANY, key } } }))?.value ?? null;
  created.cronRunExisted = Boolean(await prisma.cronRun.findUnique({ where: { name: "client-timesheets" } }));
  // Known starting point: names hidden, numbers hidden, all sections, no auto-approval, alerts to our test phone.
  for (const [key, value] of [["client_portal_show_names", "false"], ["client_portal_show_licence_numbers", "false"], ["client_timesheet_auto_approve_days", "0"], ["invoice_requires_client_approval", "false"], ["attendance_alert_phones", ALERT_PHONE]]) {
    await prisma.setting.upsert({ where: { companyId_key: { companyId: COMPANY, key } }, update: { value }, create: { companyId: COMPANY, key, value } });
  }
  await prisma.setting.deleteMany({ where: { companyId: COMPANY, key: "client_portal_sections" } });

  const mkClient = async (companyId, name) => { const c = await prisma.client.create({ data: { companyId, name } }); created.clients.push(c.id); return c; };
  const mkSite = async (companyId, clientId, name) => { const s = await prisma.site.create({ data: { companyId, clientId, name, address: `${name} St, Melbourne VIC`, billRate: 50 } }); created.sites.push(s.id); return s; };
  const cA = await mkClient(COMPANY, `${TAG} Acme`);
  const cB = await mkClient(COMPANY, `${TAG} Bolt`);
  const companyX = await prisma.company.create({ data: { id: `${tag}-x`, name: `${TAG} Other Co`, slug: `${tag}-x` } });
  created.companyX = companyX.id;
  const cX = await mkClient(companyX.id, `${TAG} Xeno`);
  const a1 = await mkSite(COMPANY, cA.id, `${TAG} Acme North`);
  const a2 = await mkSite(COMPANY, cA.id, `${TAG} Acme South`);
  const b1 = await mkSite(COMPANY, cB.id, `${TAG} Bolt Depot`);
  const x1 = await mkSite(companyX.id, cX.id, `${TAG} Xeno HQ`);

  const guards = [];
  for (const [i, phone] of PHONES.entries()) {
    const g = await prisma.guard.create({ data: { companyId: COMPANY, firstName: ["Rhea", "Omar", "Tess"][i], lastName: TAG, phone } });
    created.guards.push(g.id);
    guards.push(g);
  }
  const [g1, g2, g3] = guards;
  const gX = await prisma.guard.create({ data: { companyId: companyX.id, firstName: "Xavi", lastName: TAG, phone: "+61491571984" } });
  created.guards.push(gX.id);
  const lic = (guardId, number, extra) => prisma.licence.create({ data: { companyId: COMPANY, guardId, type: "SECURITY_1A", number, state: "VIC", ...extra } });
  await lic(g1.id, `NUM${rnd()}`, { expiryDate: new Date(Date.now() + 300 * DAY), verification: "VERIFIED", verifyMethod: "REGISTER", verifiedAt: new Date(), verifiedBy: "Secret Checker", verifyNote: "internal note" });
  await lic(g2.id, `NUM${rnd()}`, { expiryDate: new Date(Date.now() + 300 * DAY), verification: "UNVERIFIED" });
  await lic(g3.id, `NUM${rnd()}`, { expiryDate: new Date(Date.now() + 20 * DAY), verification: "VERIFIED", verifyMethod: "MANUAL", verifiedAt: new Date() });
  const licNumbers = (await prisma.licence.findMany({ where: { guardId: { in: [g1.id, g2.id, g3.id] } }, select: { number: true } })).map((l) => l.number);

  const mkRoster = async (companyId) => { const r = await prisma.roster.create({ data: { companyId, name: TAG, startDate: at(addDays(LAST_MON, -30), "00:00"), endDate: at(addDays(LAST_MON, 21), "00:00"), status: "PUBLISHED", publishedAt: new Date() } }); created.rosters.push(r.id); return r; };
  const roster = await mkRoster(COMPANY);
  const rosterX = await mkRoster(companyX.id);
  let n = 0;
  const shift = async (siteId, startAt, endAt, extra = {}, r = roster, companyId = COMPANY) => {
    const s = await prisma.shift.create({ data: { rosterId: r.id, companyId, siteId, startAt, endAt, breakMins: 30, confirmCode: `${TAG}-${n++}`, status: "CONFIRMED", publishedAt: new Date(), ...extra } });
    created.shiftIds.push(s.id);
    return s;
  };
  const workedShift = (siteId, day, guardId, extra = {}, r, companyId) => shift(siteId, at(day, "08:00"), at(day, "16:00"), { guardId, clockInAt: at(day, "07:58"), clockOutAt: at(day, "16:03"), workedStart: at(day, "08:00"), workedEnd: at(day, "16:03"), ...extra }, r, companyId);

  const now = Date.now();
  // On now: two guards clocked in at Acme North, one rostered at Acme South who hasn't clocked in.
  await shift(a1.id, new Date(now - 2 * H), new Date(now + 4 * H), { guardId: g1.id, clockInAt: new Date(now - 2 * H) });
  await shift(a1.id, new Date(now - 1 * H), new Date(now + 5 * H), { guardId: g2.id, clockInAt: new Date(now - 55 * 60_000) });
  await shift(a2.id, new Date(now - 1 * H), new Date(now + 5 * H), { guardId: g3.id });
  // Tomorrow at Acme North (counts in the next 7 days).
  const tmr = addDays(ymd(new Date()), 1);
  await shift(a1.id, at(tmr, "08:00"), at(tmr, "16:00"), { guardId: g1.id });
  // Last week: four worked at Acme North, one at Acme South (to be invoiced), one at Bolt.
  const w = [];
  for (let i = 0; i < 4; i++) w.push(await workedShift(a1.id, addDays(LAST_MON, i), [g1, g2, g3, g1][i].id, { tsStatus: "APPROVED", tsApprovedAt: new Date(), tsApprovedBy: "e2e", status: "WORKED" }));
  const wInv = await workedShift(a2.id, addDays(LAST_MON, 4), g2.id, { tsStatus: "APPROVED", status: "WORKED" });
  const wB = await workedShift(b1.id, addDays(LAST_MON, 2), g3.id);
  // Three weeks back, never actioned: due for auto-approval.
  const old = await workedShift(a1.id, addDays(LAST_MON, -14), g1.id);
  // Yesterday (this week or last): not yet due; shifted back in time later.
  const recent = await workedShift(a2.id, addDays(ymd(new Date()), -1), g3.id);
  // Another company's worked shift and query.
  const wX = await workedShift(x1.id, addDays(LAST_MON, 1), gX.id, {}, rosterX, companyX.id);

  const invoice = await prisma.invoice.create({ data: { companyId: COMPANY, number: rnd(), clientId: cA.id, status: "DRAFT", periodStart: at(LAST_MON, "00:00"), periodEnd: at(addDays(LAST_MON, 6), "00:00"), lines: { create: [{ description: "Static guarding", quantity: 8, unitPrice: 50 }] } } });
  created.invoices.push(invoice.id);

  const xUser = await prisma.clientUser.create({ data: { companyId: companyX.id, clientId: cX.id, email: `${tag}-x@example.com`, name: "Xeno User", passwordHash: await bcrypt.hash("Xeno-pass-123", 10) } });
  const xQuery = await prisma.clientHoursQuery.create({ data: { companyId: companyX.id, clientId: cX.id, shiftId: wX.id, reason: "X company's query", createdByClientUserId: xUser.id, createdByName: "Xeno User", proposedBreakMins: 0 } });
  return { cA, cB, cX, a1, a2, b1, g1, w, wInv, wB, old, recent, wX, invoice, xUser, xQuery, licNumbers };
}

async function main() {
  const d = await setup();
  const browser = await chromium.launch();
  const admin = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const au = await signIn(admin, ADMIN.email, ADMIN.password);
  if (!au || au.role !== "OWNER") throw new Error("owner sign-in failed");
  const A = (p, init) => admin.request.fetch(`${BASE}${p}`, init);

  // ---- portal users
  const emailA = `${tag}-a@example.com`, emailB = `${tag}-b@example.com`;
  const pA = await json(await A(`/api/clients/${d.cA.id}/users`, { method: "POST", data: { name: "Alice Acme", email: emailA } }));
  const pB = await json(await A(`/api/clients/${d.cB.id}/users`, { method: "POST", data: { name: "Bob Bolt", email: emailB } }));
  check("portal users created for both clients", pA?.password && pB?.password);

  // ---- owner applies the preset on Settings → Client portal
  const ap = await admin.newPage();
  await ap.goto(`${BASE}/settings`);
  await ap.locator("[data-testid=preset-guards-licences-timesheets]").click();
  check("preset ticks only guards, licences and timesheets", (await ap.locator("[data-testid=section-roster]").isChecked()) === false && (await ap.locator("[data-testid=section-timesheets]").isChecked()) && (await ap.locator("[data-testid=section-guards]").isChecked()));
  await ap.locator("[data-testid=client-portal-save]").click();
  let saved = null;
  for (let i = 0; i < 20 && !saved?.includes("timesheets"); i++) { await sleep(250); saved = (await json(await A("/api/settings")))?.settings?.client_portal_sections; }
  check("owner saves the 'Guards, licences and timesheets only' preset", saved && JSON.parse(saved).sort().join() === PRESET.sort().join(), saved);
  await ap.screenshot({ path: `${SHOTS}/client-ts-settings.png`, fullPage: false });

  // ---- client A on a phone sees only those sections
  const ctxA = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await ctxA.newPage();
  await page.goto(`${BASE}/login`);
  await page.fill("#email", emailA);
  await page.fill("#password", pA.password);
  await page.click("button[type=submit]");
  await page.waitForURL((u) => u.pathname === "/client", { timeout: 20_000 });
  const nav = page.locator("nav[aria-label='Client portal'] a");
  await page.waitForFunction(() => document.querySelectorAll("nav[aria-label='Client portal'] a").length > 2, null, { timeout: 15_000 });
  const labels = (await nav.allTextContents()).map((t) => t.trim());
  check("client nav shows only Overview, Guards on site, Timesheets, Licences, Security", labels.join("|") === "Overview|Guards on site|Timesheets|Licences|Security", labels.join("|"));
  const C = (p, init) => ctxA.request.fetch(`${BASE}${p}`, init);
  const hidden = ["/api/client/roster", "/api/client/attendance", "/api/client/incidents", "/api/client/patrols", "/api/client/documents", "/api/client/service-reports", "/api/client/requests"];
  const hs = await Promise.all(hidden.map(async (p) => (await C(p)).status()));
  check("hidden sections' APIs answer 404", hs.every((s) => s === 404), hs.join(","));
  await page.goto(`${BASE}/client/roster`);
  await page.getByText("isn't part of your portal").waitFor({ timeout: 15_000 });
  check("a hidden section's page says it isn't available", true);
  await page.goto(`${BASE}/client`);
  await page.locator("[data-testid=ov-on-duty]").waitFor({ timeout: 15_000 });
  check("overview summarises guards on duty", (await page.locator("[data-testid=ov-on-duty]").textContent()).trim() === "2");
  check("overview fits a 390px screen", (await wide(page)) <= 390);

  // ---- guards on site
  const gs = await json(await C("/api/client/guards"));
  const north = gs.locations.find((l) => l.id === d.a1.id), south = gs.locations.find((l) => l.id === d.a2.id);
  check("guards on site: 2 on duty at North, 0 of 1 at South", north?.onDuty === 2 && north.rosteredNow === 2 && south?.onDuty === 0 && south.rosteredNow === 1, JSON.stringify(gs.totals));
  check("guards on site: next 7 days counts tomorrow's shift", north.week[1] >= 1);
  check("guards on duty are numbered with licence badges, no names or phones", north.guards.map((g) => g.label).sort().join() === "Guard 1,Guard 2" && north.guards.some((g) => g.licence === "VERIFIED") && north.guards.some((g) => g.licence === "UNVERIFIED") && !PHONES.some((p) => JSON.stringify(gs).includes(p)) && !JSON.stringify(gs).includes("Rhea"));
  check("guards on site never includes another client's location", !gs.locations.some((l) => l.id === d.b1.id));
  await page.goto(`${BASE}/client/guards`);
  await page.locator("[data-testid=guards-site]").first().waitFor({ timeout: 15_000 });
  check("guards page shows the clocked-in count", (await page.locator("[data-testid=guards-on-duty]").textContent()).trim() === "2");
  check("guards page fits a 390px screen", (await wide(page)) <= 390);
  await page.screenshot({ path: `${SHOTS}/client-ts-guards.png`, fullPage: true });

  // ---- licences: numbers hidden until the owner turns them on
  let li = await json(await C("/api/client/licences"));
  const liText = JSON.stringify(li);
  check("licences lists the guards with type, state, expiry and status", li.guards.length >= 3 && li.guards.every((g) => g.licences.length >= 1) && liText.includes("Unarmed Guard") && liText.includes("EXPIRING"));
  check("licence numbers are hidden by default", !d.licNumbers.some((nmb) => liText.includes(nmb)));
  check("never the verifier's name, notes or documents", !/Secret Checker|internal note|document/i.test(liText));
  check("verification shows register check vs manual with a date", li.guards.some((g) => g.licences.some((l) => l.verifiedBy === "REGISTER" && l.verifiedAt)) && li.guards.some((g) => g.licences.some((l) => l.verifiedBy === "MANUAL")));
  await page.goto(`${BASE}/client/licences`);
  await page.getByText("What verified means").waitFor({ timeout: 15_000 });
  check("licences page explains verification and shows no number column", (await page.locator("[data-testid=licence-number]").count()) === 0);
  check("licences page fits a 390px screen", (await wide(page)) <= 390);
  await A("/api/settings", { method: "PATCH", data: { client_portal_show_licence_numbers: "true" } });
  li = await json(await C("/api/client/licences"));
  check("with the setting on, licence numbers are shown", d.licNumbers.every((nmb) => JSON.stringify(li).includes(nmb)));
  await page.reload();
  await page.locator("[data-testid=licence-number]").first().waitFor({ timeout: 15_000 });
  check("licences page shows numbers once allowed", (await page.locator("[data-testid=licence-number]").count()) >= 3);
  await A("/api/settings", { method: "PATCH", data: { client_portal_show_licence_numbers: "false" } });

  // ---- timesheets: last week by default
  await page.goto(`${BASE}/client/timesheets`);
  await page.locator("[data-testid=ts-row]").first().waitFor({ timeout: 15_000 });
  const rowIds = await page.locator("[data-testid=ts-row]").evaluateAll((els) => els.map((e) => e.getAttribute("data-shift")));
  check("timesheets default to last week with this client's worked shifts", rowIds.length === 5 && d.w.every((s) => rowIds.includes(s.id)) && rowIds.includes(d.wInv.id) && !rowIds.includes(d.wB.id), `${rowIds.length} rows`);
  check("timesheets page fits a 390px screen", (await wide(page)) <= 390);
  await page.screenshot({ path: `${SHOTS}/client-ts-timesheets.png`, fullPage: true });
  // Approve one.
  const row0 = page.locator(`[data-testid=ts-row][data-shift="${d.w[0].id}"]`);
  await row0.getByRole("button", { name: "Approve" }).click();
  await page.fill("#approve-name", "Alice A. Acme");
  await page.getByRole("dialog").getByRole("button", { name: "Approve" }).click();
  await page.locator(`[data-testid=ts-row][data-shift="${d.w[0].id}"][data-status=APPROVED]`).waitFor({ timeout: 15_000 });
  const ap0 = await prisma.clientShiftApproval.findUnique({ where: { shiftId: d.w[0].id } });
  check("client approves one shift, signed with their typed name", ap0?.status === "APPROVED" && ap0.approvedByName === "Alice A. Acme");
  // Approve all.
  await page.locator("[data-testid=ts-approve-all]").click();
  await page.getByRole("dialog").getByRole("button", { name: "Approve" }).click();
  await page.waitForFunction(() => document.querySelector("[data-testid=ts-pending]")?.textContent?.trim() === "0", null, { timeout: 15_000 });
  const approvedNow = await prisma.clientShiftApproval.count({ where: { shiftId: { in: [...d.w.map((s) => s.id), d.wInv.id] }, status: "APPROVED" } });
  check("'Approve all' approves the rest of the week", approvedNow === 5, String(approvedNow));
  check("client B's shift was not touched", (await prisma.clientShiftApproval.count({ where: { shiftId: d.wB.id } })) === 0);

  // ---- hours query on another shift
  const target = d.w[1];
  const rowT = page.locator(`[data-testid=ts-row][data-shift="${target.id}"]`);
  await rowT.getByRole("button", { name: "Request adjustment" }).click();
  const dlg = page.getByRole("dialog");
  await dlg.locator("#adj-end").fill("3pm");
  await page.keyboard.press("Enter");
  await dlg.locator("#adj-break").fill("30");
  await dlg.locator("#adj-reason").fill(`${TAG} guard left at 3 pm when the store closed`);
  await dlg.getByRole("button", { name: "Send request" }).click();
  await page.locator(`[data-testid=ts-row][data-shift="${target.id}"][data-status=QUERIED]`).waitFor({ timeout: 15_000 });
  const q = await prisma.clientHoursQuery.findFirst({ where: { shiftId: target.id, status: "OPEN" } });
  check("client raises an adjustment with proposed times", q && q.proposedEnd?.getTime() === at(addDays(LAST_MON, 1), "15:00").getTime() && q.proposedBreakMins === 30);
  let sms = 0;
  for (let i = 0; i < 40 && !sms; i++) {
    sms = await prisma.smsLog.count({ where: { toNumber: ALERT_PHONE, receivedAt: { gte: startedAt }, body: { contains: `${TAG} Acme` } } });
    if (!sms) { if (i === 10) await cron("jobs"); await sleep(250); }
  }
  check("the manager on call is texted about the query", sms === 1);
  const before = (await json(await A("/api/dashboard")))?.kpis?.requestsPending;
  const ov = await json(await A("/api/overview"));
  check("open client queries count in the requests badge and the action centre", typeof before === "number" && before >= 1 && JSON.stringify(ov?.actions ?? []).includes("clientqueries"), `badge ${before}`);

  // ---- admin accepts in Requests → Client queries
  await ap.goto(`${BASE}/requests?tab=client`);
  const card = ap.locator(`[data-testid=client-query][data-id="${q.id}"]`);
  await card.waitFor({ timeout: 15_000 });
  const cardText = await card.textContent();
  check("console shows the clock record, timesheet and proposal side by side", cardText.includes("Clock record") && cardText.includes("Timesheet now") && cardText.includes("Client proposes") && cardText.includes("15:00"));
  await ap.screenshot({ path: `${SHOTS}/client-ts-requests.png`, fullPage: false });
  await card.getByRole("button", { name: "Accept", exact: true }).click();
  await card.waitFor({ state: "detached", timeout: 15_000 });
  const t2 = await prisma.shift.findUniqueOrThrow({ where: { id: target.id } });
  check("accepting updates the worked times on the timesheet", t2.workedEnd?.getTime() === at(addDays(LAST_MON, 1), "15:00").getTime() && t2.tsStatus === "APPROVED");
  const mq = await json(await C("/api/client/timesheets/queries"));
  check("client sees the query ACCEPTED", mq.queries.find((x) => x.id === q.id)?.status === "ACCEPTED");
  check("client approval reset to PENDING", (await prisma.clientShiftApproval.findUnique({ where: { shiftId: target.id } }))?.status === "PENDING");
  check("the client was emailed (or logged without a provider)", (await prisma.emailLog.count({ where: { toEmail: emailA, createdAt: { gte: startedAt } } })) === 1);
  await page.reload();
  const rowT2 = page.locator(`[data-testid=ts-row][data-shift="${target.id}"][data-status=PENDING]`);
  await rowT2.waitFor({ timeout: 15_000 });
  check("the timesheet row shows the new finish", (await rowT2.locator("[data-testid=ts-actual]").textContent()).includes("15:00"));
  await rowT2.getByRole("button", { name: "Approve" }).click();
  await page.fill("#approve-name", "Alice A. Acme");
  await page.getByRole("dialog").getByRole("button", { name: "Approve" }).click();
  await page.locator(`[data-testid=ts-row][data-shift="${target.id}"][data-status=APPROVED]`).waitFor({ timeout: 15_000 });
  check("client approves the adjusted shift", true);

  // ---- a query on an invoiced shift can't be accepted onto the timesheet
  let r = await C("/api/client/timesheets/queries", { method: "POST", data: { shiftId: d.wInv.id, breakMins: 0, reason: "No break was taken that day" } });
  const qInv = await json(r);
  check("query raised on a not-yet-invoiced shift", r.status() === 201);
  await prisma.shift.update({ where: { id: d.wInv.id }, data: { invoiceId: d.invoice.id } });
  r = await A(`/api/client-queries/${qInv.id}`, { method: "POST", data: { action: "accept" } });
  const accErr = await json(r);
  check("accepting a query on an invoiced shift is refused with a reason", r.status() === 409 && /already billed/.test(accErr?.error ?? ""), accErr?.error);
  await ap.goto(`${BASE}/requests?tab=client`);
  const invCard = ap.locator(`[data-testid=client-query][data-id="${qInv.id}"]`);
  await invCard.waitFor({ timeout: 15_000 });
  check("console explains the invoiced shift and offers no accept", (await invCard.textContent()).includes("Already billed") && (await invCard.getByRole("button", { name: "Accept", exact: true }).count()) === 0);
  r = await A(`/api/client-queries/${qInv.id}`, { method: "POST", data: { action: "decline", note: "Adjusted on the invoice instead" } });
  check("admin declines with a note", r.ok());
  check("client can't raise a new query on the invoiced shift", (await C("/api/client/timesheets/queries", { method: "POST", data: { shiftId: d.wInv.id, breakMins: 0, reason: "Again please" } })).status() === 409);

  // ---- invoicing waits for the client when the owner requires it
  const unapproved = await prisma.shift.create({ data: { rosterId: created.rosters[0], companyId: COMPANY, siteId: d.a1.id, guardId: d.g1.id, startAt: at(addDays(LAST_MON, 5), "08:00"), endAt: at(addDays(LAST_MON, 5), "16:00"), breakMins: 30, confirmCode: `${TAG}-u`, status: "WORKED", tsStatus: "APPROVED", clockInAt: at(addDays(LAST_MON, 5), "08:00"), clockOutAt: at(addDays(LAST_MON, 5), "16:00"), workedStart: at(addDays(LAST_MON, 5), "08:00"), workedEnd: at(addDays(LAST_MON, 5), "16:00") } });
  created.shiftIds.push(unapproved.id);
  const billable = async () => json(await A(`/api/invoices/billable?clientId=${d.cA.id}&from=${LAST_MON}&to=${addDays(LAST_MON, 6)}`));
  let bl = await billable();
  check("by default unapproved shifts are billable", bl.shifts.some((s) => s.id === unapproved.id) && bl.shifts.some((s) => s.id === d.w[0].id));
  await A("/api/settings", { method: "PATCH", data: { invoice_requires_client_approval: "true" } });
  bl = await billable();
  check("with client approval required, unapproved shifts are left off", !bl.shifts.some((s) => s.id === unapproved.id) && bl.shifts.some((s) => s.id === d.w[0].id) && bl.clientHold?.awaitingClient >= 1, JSON.stringify(bl.clientHold));
  await A("/api/settings", { method: "PATCH", data: { invoice_requires_client_approval: "false" } });

  // ---- auto-approval by the scheduled task, in the company's timezone
  await A("/api/settings", { method: "PATCH", data: { client_timesheet_auto_approve_days: "3" } });
  let cr = await cron("client-timesheets");
  check("scheduled task runs", cr.status === 200, JSON.stringify(cr.body));
  check("a shift left alone past its week + 3 days is approved automatically", (await prisma.clientShiftApproval.findUnique({ where: { shiftId: d.old.id } }))?.status === "APPROVED_AUTO");
  check("a recent shift is not yet", !(await prisma.clientShiftApproval.findUnique({ where: { shiftId: d.recent.id } })));
  const back = 14 * DAY;
  await prisma.shift.update({ where: { id: d.recent.id }, data: { startAt: new Date(d.recent.startAt.getTime() - back), endAt: new Date(d.recent.endAt.getTime() - back), clockInAt: new Date(d.recent.clockInAt.getTime() - back), clockOutAt: new Date(d.recent.clockOutAt.getTime() - back), workedStart: new Date(d.recent.workedStart.getTime() - back), workedEnd: new Date(d.recent.workedEnd.getTime() - back) } });
  cr = await cron("client-timesheets");
  check("once its timestamps are two weeks back, it's approved automatically too", (await prisma.clientShiftApproval.findUnique({ where: { shiftId: d.recent.id } }))?.status === "APPROVED_AUTO", JSON.stringify(cr.body));
  await A("/api/settings", { method: "PATCH", data: { client_timesheet_auto_approve_days: "0" } });

  // ---- cross-client and cross-company refusals
  const ctxB = await browser.newContext();
  check("client B signs in", (await signIn(ctxB, emailB, pB.password))?.role === "CLIENT");
  const CB = (p, init) => ctxB.request.fetch(`${BASE}${p}`, init);
  check("client B can't approve client A's shift", (await CB("/api/client/timesheets/approve", { method: "POST", data: { shiftIds: [d.w[2].id], name: "Bob Bolt" } })).status() === 404);
  check("client B can't query client A's shift", (await CB("/api/client/timesheets/queries", { method: "POST", data: { shiftId: d.w[2].id, breakMins: 0, reason: "Not ours at all" } })).status() === 404);
  check("client B can't withdraw client A's query", (await CB(`/api/client/timesheets/queries/${qInv.id}`, { method: "POST", data: { action: "withdraw" } })).status() === 404);
  const bts = await json(await CB(`/api/client/timesheets?week=${LAST_MON}`));
  check("client B's timesheets list only client B's shift", bts.rows.length === 1 && bts.rows[0].id === d.wB.id);
  const ctxX = await browser.newContext();
  check("another company's client user signs in", (await signIn(ctxX, `${tag}-x@example.com`, "Xeno-pass-123"))?.role === "CLIENT");
  check("another company's client can't approve this company's shift", (await ctxX.request.post(`${BASE}/api/client/timesheets/approve`, { data: { shiftIds: [d.w[2].id], name: "Xeno" } })).status() === 404);
  check("admin can't see or decide another company's query", !JSON.stringify(await json(await A("/api/client-queries?status=all"))).includes(d.xQuery.id) && (await A(`/api/client-queries/${d.xQuery.id}`, { method: "POST", data: { action: "decline", note: "nope" } })).status() === 404);
  check("admin can't read another company's client sections", (await A(`/api/clients/${d.cX.id}/portal-sections`)).status() === 404);
  check("client sessions are refused by the console client-queries API", [401, 403].includes((await C("/api/client-queries")).status()));

  await browser.close();
}

main()
  .catch((e) => { console.error(e); results.push({ name: "script error", ok: false }); })
  .finally(async () => {
    await cleanup().catch((e) => { console.error("cleanup failed", e); results.push({ name: "cleanup", ok: false }); });
    const left = await prisma.client.count({ where: { name: { startsWith: TAG } } }) + await prisma.site.count({ where: { name: { startsWith: TAG } } }) + await prisma.guard.count({ where: { lastName: TAG } }) + await prisma.roster.count({ where: { name: TAG } });
    check("cleanup removed everything the test created", left === 0, `${left} left`);
    const restored = await Promise.all(SETTINGS.map(async (k) => ((await prisma.setting.findUnique({ where: { companyId_key: { companyId: COMPANY, key: k } } }))?.value ?? null) === created.settings[k]));
    check("settings restored", restored.every(Boolean));
    await prisma.$disconnect();
    const failed = results.filter((x) => !x.ok).length;
    console.log(`\n${results.length - failed} passed, ${failed} failed`);
    process.exit(failed ? 1 : 0);
  });
