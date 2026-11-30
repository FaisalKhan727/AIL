// End-to-end check of the client portal (/client) against a running
// production build. Creates two clients with their own locations, shifts,
// incidents, alarms, patrols, invoices and quotes in the seeded co_auswide
// company, plus a throwaway second company, checks that each client user
// sees only their own client's data, and removes all of it at the end.
//
//   NEXTAUTH_URL=http://localhost:3400 npx next start -p 3400 > server.log 2>&1 &
//   BASE_URL=http://localhost:3400 node scripts/e2e-client-portal.mjs
//
// Needs Playwright (PLAYWRIGHT_DIR, default the global install).
import { createRequire } from "node:module";
import path from "node:path";
import bcrypt from "bcryptjs";
import { PrismaClient } from "@prisma/client";
import { fromZonedTime, toZonedTime } from "date-fns-tz";

const require = createRequire(path.join(process.env.PLAYWRIGHT_DIR || "/opt/node-tools/node_modules", "noop.js"));
const { chromium } = require("playwright");

const BASE = process.env.BASE_URL || "http://localhost:3400";
const SHOTS = process.env.SHOT_DIR || "/tmp";
const TZ = "Australia/Melbourne";
const COMPANY = "co_auswide";
const ADMIN = { email: "info@auswidesecurityexperts.com.au", password: "Auswide@2016" };
const TAG = `E2E-CP-${Date.now().toString(36)}`;
const tag = TAG.toLowerCase();
const PHONES = ["+61491571901", "+61491571902", "+61491571903"];
const SETTING = "client_portal_show_names";
const rnd = () => 900_000 + Math.floor(Math.random() * 90_000);

const prisma = new PrismaClient();
const results = [];
function check(name, ok, detail = "") {
  results.push({ name, ok: Boolean(ok) });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  — ${detail}` : ""}`);
}

const pad = (n) => String(n).padStart(2, "0");
function localDate(offsetDays) {
  const z = toZonedTime(new Date(Date.now() + offsetDays * 86_400_000), TZ);
  return `${z.getFullYear()}-${pad(z.getMonth() + 1)}-${pad(z.getDate())}`;
}
const at = (day, hm) => fromZonedTime(`${day}T${hm}:00`, TZ);
const H = 3_600_000;
const MIN = 60_000;

async function json(res) { try { return await res.json(); } catch { return null; } }
async function csrf(ctx) { return (await json(await ctx.request.get(`${BASE}/api/auth/csrf`))).csrfToken; }
async function signIn(ctx, email, password) {
  await ctx.request.post(`${BASE}/api/auth/callback/credentials`, { form: { email, password, csrfToken: await csrf(ctx), json: "true" } });
  return (await json(await ctx.request.get(`${BASE}/api/auth/session`)))?.user ?? null;
}

const created = { clients: [], sites: [], guards: [], rosterId: null, incidents: [], alarms: [], runs: [], invoices: [], quotes: [], subs: [], subUsers: [], companyX: null, setting: undefined };

async function cleanup() {
  const cx = created.companyX;
  if (created.rosterId) await prisma.roster.deleteMany({ where: { id: created.rosterId } }); // shifts cascade
  await prisma.incident.deleteMany({ where: { id: { in: created.incidents } } }); // updates, photo cascade
  await prisma.alarm.deleteMany({ where: { id: { in: created.alarms } } });
  await prisma.patrolRun.deleteMany({ where: { id: { in: created.runs } } }); // stops, jobs, scans cascade
  await prisma.invoice.deleteMany({ where: { id: { in: created.invoices } } }); // lines, payments cascade
  await prisma.quote.deleteMany({ where: { id: { in: created.quotes } } });
  await prisma.subcontractorUser.deleteMany({ where: { id: { in: created.subUsers } } });
  await prisma.subcontractor.deleteMany({ where: { id: { in: created.subs } } });
  if (created.guards.length) {
    await prisma.smsLog.deleteMany({ where: { guardId: { in: created.guards } } });
    await prisma.guard.deleteMany({ where: { id: { in: created.guards } } }); // licences cascade
  }
  await prisma.site.deleteMany({ where: { id: { in: created.sites } } });
  await prisma.clientUser.deleteMany({ where: { clientId: { in: created.clients } } });
  await prisma.clientRequest.deleteMany({ where: { clientId: { in: created.clients } } });
  await prisma.client.deleteMany({ where: { id: { in: created.clients } } });
  if (cx) {
    await prisma.setting.deleteMany({ where: { companyId: cx } });
    await prisma.company.deleteMany({ where: { id: cx } });
  }
  if (created.setting === null) await prisma.setting.deleteMany({ where: { companyId: COMPANY, key: SETTING } });
  else if (created.setting !== undefined) await prisma.setting.update({ where: { companyId_key: { companyId: COMPANY, key: SETTING } }, data: { value: created.setting } });
}

async function setup() {
  const prior = await prisma.setting.findUnique({ where: { companyId_key: { companyId: COMPANY, key: SETTING } } });
  created.setting = prior ? prior.value : null;

  const mkClient = async (companyId, name) => { const c = await prisma.client.create({ data: { companyId, name, slaAlarmMins: 10, slaPatrolPct: 90 } }); created.clients.push(c.id); return c; };
  const mkSite = async (companyId, clientId, name) => { const s = await prisma.site.create({ data: { companyId, clientId, name, address: `${name} St, Melbourne VIC` } }); created.sites.push(s.id); return s; };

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
  await prisma.licence.create({ data: { companyId: COMPANY, guardId: g1.id, type: "SECURITY_1A", number: `${rnd()}`, expiryDate: new Date(Date.now() + 300 * 86_400_000), verification: "VERIFIED", verifiedAt: new Date() } });

  const roster = await prisma.roster.create({ data: { companyId: COMPANY, name: TAG, startDate: at(localDate(-4), "00:00"), endDate: at(localDate(6), "00:00"), status: "PUBLISHED", publishedAt: new Date() } });
  created.rosterId = roster.id;
  let n = 0;
  const shift = (siteId, startAt, endAt, extra = {}) => prisma.shift.create({ data: { rosterId: roster.id, companyId: COMPANY, siteId, startAt, endAt, confirmCode: `${TAG}-${n++}`, status: "CONFIRMED", ...extra } });
  const now = Date.now();
  // Running now at Acme North: one guard clocked in, one not.
  await shift(a1.id, new Date(now - 1 * H), new Date(now + 3 * H), { guardId: g1.id, clockInAt: new Date(now - 1 * H), workedStart: new Date(now - 1 * H) });
  await shift(a1.id, new Date(now - 1 * H), new Date(now + 3 * H), { guardId: g2.id });
  // Tomorrow.
  const t1 = localDate(1);
  const upcoming = await shift(a1.id, at(t1, "08:00"), at(t1, "16:00"), { guardId: g1.id, breakMins: 30, role: "Concierge" });
  const unfilled = await shift(a2.id, at(t1, "18:00"), at(t1, "23:00"), { guardId: null, status: "PENDING" });
  const bShift = await shift(b1.id, at(t1, "08:00"), at(t1, "16:00"), { guardId: g3.id });
  // Done: approved timesheet 7.5 h, clocked-only 3.5 h, no-show 0 h of 8.
  const y = localDate(-1), y2 = localDate(-2);
  await shift(a1.id, at(y, "08:00"), at(y, "16:00"), { guardId: g1.id, breakMins: 30, status: "WORKED", tsStatus: "APPROVED", clockInAt: at(y, "07:58"), clockOutAt: at(y, "16:02"), workedStart: at(y, "08:00"), workedEnd: at(y, "16:00") });
  await shift(a2.id, at(y, "08:00"), at(y, "12:00"), { guardId: g2.id, clockInAt: at(y, "08:30"), clockOutAt: at(y, "12:00"), workedStart: at(y, "08:30") });
  await shift(a1.id, at(y2, "08:00"), at(y2, "16:00"), { guardId: g2.id });
  await shift(b1.id, at(y, "08:00"), at(y, "16:00"), { guardId: g3.id, clockInAt: at(y, "08:00"), clockOutAt: at(y, "16:00") });

  // Incidents with a photo each.
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
  const mkInc = async (companyId, siteId, type) => {
    const i = await prisma.incident.create({ data: { companyId, ref: rnd(), siteId, type, severity: "MEDIUM", narrative: `${TAG} ${type} reported at the loading dock.`, photo: { create: { mime: "image/png", data: png } }, updates: { create: { actor: "Control room", text: "Logged" } } } });
    created.incidents.push(i.id);
    return i;
  };
  const incA = await mkInc(COMPANY, a1.id, "Trespassing");
  const incB = await mkInc(COMPANY, b1.id, "Theft");
  const incX = await mkInc(companyX.id, x1.id, "Vandalism");

  const mkAlarm = async (companyId, siteId, mins) => {
    const trig = new Date(now - 2 * H);
    const a = await prisma.alarm.create({ data: { companyId, ref: rnd(), siteId, type: "Intruder", priority: "HIGH", status: "RESOLVED", triggeredAt: trig, dispatchedAt: new Date(trig.getTime() + MIN), onSceneAt: new Date(trig.getTime() + mins * MIN), resolvedAt: new Date(trig.getTime() + 30 * MIN), outcome: "Secured" } });
    created.alarms.push(a.id);
    return a;
  };
  const alA = await mkAlarm(COMPANY, a1.id, 6);
  const alB = await mkAlarm(COMPANY, b1.id, 20);

  const mkRun = async (clientId, code) => {
    const r = await prisma.patrolRun.create({ data: { companyId: COMPANY, code, name: `${TAG} ${code}`, clientId, rate: 50, stops: { create: [{ position: 0, name: "Gate" }, { position: 1, name: "Car park" }] } }, include: { stops: true } });
    created.runs.push(r.id);
    const job = await prisma.patrolJob.create({ data: { companyId: COMPANY, runId: r.id, date: new Date(`${y}T00:00:00Z`), status: "COMPLETED", stopCount: 2, rate: 50, startedAt: at(y, "22:00"), completedAt: at(y, "22:40"), scans: { create: r.stops.map((s) => ({ stopId: s.id, stopName: s.name, status: "SCANNED" })) } } });
    return job;
  };
  const jobA = await mkRun(cA.id, "CPA");
  const jobB = await mkRun(cB.id, "CPB");

  const mkInvoice = async (companyId, clientId, status) => {
    const inv = await prisma.invoice.create({ data: { companyId, number: rnd(), clientId, status, periodStart: new Date(`${localDate(-14)}T00:00:00Z`), periodEnd: new Date(`${y}T00:00:00Z`), issuedAt: status === "DRAFT" ? null : new Date(), dueAt: new Date(Date.now() + 14 * 86_400_000), publicToken: status === "DRAFT" ? null : `${tag}-${rnd()}-${"t".repeat(24)}`, lines: { create: [{ description: "Static guarding", quantity: 10, unitPrice: 55 }] } } });
    created.invoices.push(inv.id);
    return inv;
  };
  const invA = await mkInvoice(COMPANY, cA.id, "SENT");
  const invAdraft = await mkInvoice(COMPANY, cA.id, "DRAFT");
  const invB = await mkInvoice(COMPANY, cB.id, "SENT");
  const invX = await mkInvoice(companyX.id, cX.id, "SENT");

  const mkQuote = async (clientId) => {
    const q = await prisma.quote.create({ data: { companyId: COMPANY, number: rnd(), clientId, status: "SENT", sentAt: new Date(), validUntil: new Date(`${localDate(20)}T00:00:00Z`), publicToken: `${tag}-q${rnd()}-${"q".repeat(24)}`, siteName: `${TAG} event`, lines: { create: [{ description: "Event guards", quantity: 8, unit: "hour", rate: 60 }] } } });
    created.quotes.push(q.id);
    return q;
  };
  const qA = await mkQuote(cA.id);
  const qB = await mkQuote(cB.id);

  // A subcontractor portal user, to check other portal roles are refused.
  const sub = await prisma.subcontractor.create({ data: { companyId: COMPANY, name: `${TAG} Subco` } });
  created.subs.push(sub.id);
  const subUser = await prisma.subcontractorUser.create({ data: { companyId: COMPANY, subcontractorId: sub.id, email: `${tag}-sub@example.com`, name: "Sub Person", passwordHash: await bcrypt.hash("Sub-pass-123", 10) } });
  created.subUsers.push(subUser.id);

  return { cA, cB, cX, a1, a2, b1, x1, g1, upcoming, unfilled, bShift, incA, incB, incX, alA, alB, jobA, jobB, invA, invAdraft, invB, invX, qA, qB, subUser };
}

async function main() {
  const d = await setup();
  const browser = await chromium.launch();
  const admin = await browser.newContext();
  const au = await signIn(admin, ADMIN.email, ADMIN.password);
  if (!au || au.role === "CLIENT") throw new Error("admin sign-in failed");
  const A = (p, init) => admin.request.fetch(`${BASE}${p}`, init);
  await A("/api/settings", { method: "PATCH", data: { [SETTING]: "false" } });

  // ---- admin gives portal access
  const emailA = `${tag}-a@example.com`, emailB = `${tag}-b@example.com`;
  let r = await A(`/api/clients/${d.cA.id}/users`, { method: "POST", data: { name: "Alice Acme", email: emailA } });
  const pA = await json(r);
  check("admin adds a client portal user and gets a one-time password", r.status() === 201 && typeof pA?.password === "string" && pA.password.length >= 10);
  r = await A(`/api/clients/${d.cB.id}/users`, { method: "POST", data: { name: "Bob Bolt", email: emailB } });
  const pB = await json(r);
  check("second client gets its own portal user", r.status() === 201);
  r = await A(`/api/clients/${d.cA.id}/users`, { method: "POST", data: { name: "Dup", email: ADMIN.email } });
  check("an email that already signs in elsewhere is refused", r.status() === 409);
  r = await A(`/api/clients/${d.cX.id}/users`, { method: "POST", data: { name: "X", email: `${tag}-x@example.com` } });
  check("admin can't give access to another company's client", r.status() === 404);
  const users = await json(await A(`/api/clients/${d.cA.id}/users`));
  check("portal users are listed for the client", Array.isArray(users) && users.length === 1 && users[0].email === emailA && !("passwordHash" in users[0]));

  // ---- client A signs in through the real login screen, on a phone
  const ctxA = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await ctxA.newPage();
  await page.goto(`${BASE}/login`);
  await page.fill("#email", emailA);
  await page.fill("#password", pA.password);
  await page.click("button[type=submit]");
  await page.waitForURL((u) => u.pathname === "/client", { timeout: 20_000 });
  check("client user lands on /client after signing in", new URL(page.url()).pathname === "/client");
  await page.getByText("Today at your locations").waitFor({ timeout: 15_000 });
  const rows = await page.locator("[data-testid=coverage-row]").allTextContents();
  check("overview lists only the client's locations", rows.length === 2 && rows.every((t) => t.includes(`${TAG} Acme`)), `${rows.length} rows`);
  const north = rows.find((t) => t.includes("Acme North")) ?? "";
  check("overview shows coverage now (1 on duty of 2 rostered)", /1\s*on duty of 2 now/.test(north) && north.includes("1 not yet on duty"), north);
  const wide = await page.evaluate(() => document.documentElement.scrollWidth);
  check("overview fits a 390px screen", wide <= 390, `scrollWidth ${wide}`);
  await page.screenshot({ path: `${SHOTS}/client-portal-overview.png`, fullPage: true });

  const C = (p, init) => ctxA.request.fetch(`${BASE}${p}`, init);
  const ov = await json(await C("/api/client/overview"));
  const northOv = ov.locations.find((l) => l.id === d.a1.id);
  check("overview API: on duty and next 7 days' hours", ov.totals.onDuty === 1 && ov.totals.rosteredNow === 2 && northOv?.week.reduce((a, b) => a + b, 0) >= 7.5 && ov.totals.openIncidents === 1, JSON.stringify(ov.totals));
  check("overview API: recent alarms are the client's own", ov.alarms.length === 1 && ov.alarms[0].id === d.alA.id && ov.alarms[0].responseMins === 6);

  // ---- roster: no names by default, verified badge, no other client's shifts
  let ro = await json(await C("/api/client/roster?days=7"));
  const up = ro.shifts.find((s) => s.id === d.upcoming.id);
  check("roster shows the upcoming shift with 'Guard' and a verified licence", up?.guard === "Guard" && up.licenceVerified === true && up.hours === 7.5 && up.role === "Concierge");
  check("roster shows an unfilled shift as to be assigned", ro.shifts.find((s) => s.id === d.unfilled.id)?.status === "To be assigned");
  check("roster never includes another client's shift", !ro.shifts.some((s) => s.id === d.bShift.id || s.siteId === d.b1.id));
  check("roster never exposes guard ids or phones", !JSON.stringify(ro).includes(d.g1.id) && !JSON.stringify(ro).includes(PHONES[0]));
  await A("/api/settings", { method: "PATCH", data: { [SETTING]: "true" } });
  ro = await json(await C("/api/client/roster?days=7"));
  check("with the setting on, guard names are shown", ro.shifts.find((s) => s.id === d.upcoming.id)?.guard === `Rhea ${TAG}`);
  await A("/api/settings", { method: "PATCH", data: { [SETTING]: "false" } });
  await page.goto(`${BASE}/client/roster`);
  await page.locator("[data-testid=roster-row]").first().waitFor({ timeout: 15_000 });
  const guardCells = await page.locator("[data-testid=roster-guard]").allTextContents();
  check("roster page fits a 390px screen", (await page.evaluate(() => document.documentElement.scrollWidth)) <= 390);
  check("roster page shows 'Guard' and Verified, no names", guardCells.some((t) => t.includes("Guard") && t.includes("Verified")) && !guardCells.some((t) => t.includes("Rhea")));
  await page.screenshot({ path: `${SHOTS}/client-portal-roster.png`, fullPage: true });

  // ---- attendance: delivered vs rostered
  const att = await json(await C(`/api/client/attendance?from=${localDate(-3)}&to=${localDate(0)}`));
  check("attendance: 3 completed shifts, 19.5 h rostered, 11 h delivered", att.totals.shifts === 3 && att.totals.rostered === 19.5 && att.totals.delivered === 11, JSON.stringify(att.totals));
  const approved = att.rows.find((x) => x.source === "TIMESHEET");
  check("attendance: approved timesheet times are the actual times", approved && new Date(approved.actualStart).getTime() === at(localDate(-1), "08:00").getTime() && approved.delivered === 7.5);
  const clocked = att.rows.find((x) => x.source === "CLOCK");
  check("attendance: otherwise clock times", clocked && new Date(clocked.actualStart).getTime() === at(localDate(-1), "08:30").getTime() && clocked.delivered === 3.5);
  check("attendance: per-location summary", att.bySite.length === 2 && att.bySite.find((s) => s.siteId === d.a1.id)?.rostered === 15.5);
  check("attendance never includes another client's shift", !att.rows.some((x) => x.siteId === d.b1.id));
  await page.goto(`${BASE}/client/attendance?x=1`);
  await page.locator("[data-testid=att-row]").first().waitFor({ timeout: 15_000 });
  const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "CSV" }).click()]);
  const csv = await (await download.createReadStream()).toArray().then((b) => Buffer.concat(b).toString("utf8"));
  check("attendance CSV export has scheduled and actual columns", csv.includes("Scheduled start") && csv.includes("Hours delivered") && csv.includes(`${TAG} Acme North`) && !csv.includes("Bolt"));
  check("attendance page fits a 390px screen", (await page.evaluate(() => document.documentElement.scrollWidth)) <= 390);

  // ---- incidents: own only, photo and comments scoped
  const inc = await json(await C("/api/client/incidents"));
  check("incidents: only the client's own", inc.incidents.length === 1 && inc.incidents[0].id === d.incA.id && inc.incidents[0].hasPhoto);
  check("incidents: internal fields are not sent", !("assignedTo" in inc.incidents[0]) && !("notifyClient" in inc.incidents[0]) && !("guardId" in inc.incidents[0]));
  r = await C(`/api/client/incidents/${d.incA.id}/photo`);
  check("incident photo opens for the client's own incident", r.status() === 200 && r.headers()["content-type"] === "image/png");
  check("another client's incident photo is not found", (await C(`/api/client/incidents/${d.incB.id}/photo`)).status() === 404);
  check("another company's incident photo is not found", (await C(`/api/client/incidents/${d.incX.id}/photo`)).status() === 404);
  r = await C(`/api/client/incidents/${d.incA.id}/comments`, { method: "POST", data: { text: "Our manager saw a white van." } });
  check("client can comment on their incident", r.status() === 201 && (await json(r))?.actor === "Alice Acme (client)");
  check("client can't comment on another client's incident", (await C(`/api/client/incidents/${d.incB.id}/comments`, { method: "POST", data: { text: "x" } })).status() === 404);
  check("client can't comment on another company's incident", (await C(`/api/client/incidents/${d.incX.id}/comments`, { method: "POST", data: { text: "x" } })).status() === 404);
  check("client can't edit an incident through the admin API", [401, 403].includes((await C(`/api/incidents/${d.incA.id}`, { method: "PATCH", data: { status: "RESOLVED" } })).status()));
  await page.goto(`${BASE}/client/incidents`);
  await page.locator("[data-testid=incident-row] button").first().click();
  await page.getByText("Our manager saw a white van.").waitFor({ timeout: 15_000 });
  check("incident page shows the timeline with the client's comment", true);
  check("incidents page fits a 390px screen", (await page.evaluate(() => document.documentElement.scrollWidth)) <= 390);
  await page.screenshot({ path: `${SHOTS}/client-portal-incidents.png`, fullPage: true });

  // ---- patrols and alarms
  const pa = await json(await C(`/api/client/patrols?from=${localDate(-3)}&to=${localDate(0)}`));
  check("patrols: own run's job with 2 of 2 checkpoints", pa.jobs.length === 1 && pa.jobs[0].id === d.jobA.id && pa.jobs[0].scanned === 2 && pa.jobs[0].total === 2);
  check("alarms: own alarm with a 6 minute response within the 10 minute SLA", pa.alarms.length === 1 && pa.alarms[0].id === d.alA.id && pa.alarms[0].responseMins === 6 && pa.alarms[0].withinClientSla === true);
  check("patrols and alarms never include another client's", !JSON.stringify(pa).includes(d.jobB.id) && !JSON.stringify(pa).includes(d.alB.id));
  await page.goto(`${BASE}/client/patrols`);
  await page.locator("[data-testid=patrol-row]").first().waitFor({ timeout: 15_000 });
  check("patrols page fits a 390px screen", (await page.evaluate(() => document.documentElement.scrollWidth)) <= 390);

  // ---- invoices and quotes
  const docs = await json(await C("/api/client/documents"));
  check("invoices: issued invoice listed, draft hidden", docs.invoices.length === 1 && docs.invoices[0].id === d.invA.id && docs.invoices[0].total === 605 && docs.invoices[0].balance === 605);
  check("invoices and quotes never include another client's or company's", !JSON.stringify(docs).includes(d.invB.id) && !JSON.stringify(docs).includes(d.invX.id) && !JSON.stringify(docs).includes(d.qB.id) && !JSON.stringify(docs).includes(d.invAdraft.id));
  check("quote listed with a respond link", docs.quotes.length === 1 && docs.quotes[0].id === d.qA.id && docs.quotes[0].canAnswer && docs.quotes[0].url === `/q/${d.qA.publicToken}`);
  r = await C(docs.invoices[0].url);
  check("invoice view link opens", r.status() === 200 && (await r.text()).includes("605"));
  check("client can't open the admin print view of another client's invoice", !(await (await C(`/print/invoices/${d.invB.id}`)).text()).includes("Static guarding"));
  check("client can't read invoices through the admin API", [401, 403].includes((await C(`/api/invoices/${d.invB.id}`)).status()));
  await page.goto(`${BASE}/client/invoices`);
  await page.locator("[data-testid=invoice-row]").first().waitFor({ timeout: 15_000 });
  check("invoices page fits a 390px screen", (await page.evaluate(() => document.documentElement.scrollWidth)) <= 390);
  await page.screenshot({ path: `${SHOTS}/client-portal-invoices.png`, fullPage: true });

  // ---- requests
  check("a request about another client's location is refused", (await C("/api/client/requests", { method: "POST", data: { kind: "EXTRA_SHIFT", siteId: d.b1.id, details: "Extra guard please" } })).status() === 400);
  await page.goto(`${BASE}/client/requests`);
  await page.selectOption("#rq-kind", "EXTRA_SHIFT");
  await page.selectOption("#rq-site", d.a1.id);
  // Date plus the time picker (typed the way people say it).
  await page.fill("#rq-start", localDate(5));
  await page.getByLabel("From time").fill("6pm"); await page.keyboard.press("Enter");
  await page.fill("#rq-end", localDate(5));
  await page.getByLabel("To time").fill("11pm"); await page.keyboard.press("Enter");
  await page.fill("#rq-details", `${TAG} two guards for our end of year party`);
  await page.getByRole("button", { name: "Send request" }).click();
  await page.locator("[data-testid=request-row]").first().waitFor({ timeout: 15_000 });
  check("requests page fits a 390px screen", (await page.evaluate(() => document.documentElement.scrollWidth)) <= 390);
  await page.screenshot({ path: `${SHOTS}/client-portal-requests.png`, fullPage: true });
  const mine = await json(await C("/api/client/requests"));
  const req = mine.requests[0];
  check("client submits a service request from the form", mine.requests.length === 1 && req.kind === "EXTRA_SHIFT" && req.siteId === d.a1.id && req.status === "NEW" && req.preferredStart);
  const adminList = await json(await A("/api/client-requests?status=open"));
  check("admins see the request", adminList.requests.some((x) => x.id === req.id && x.client.id === d.cA.id));
  r = await A(`/api/client-requests/${req.id}`, { method: "PATCH", data: { status: "ACKNOWLEDGED", response: "Booked two guards." } });
  check("admin acknowledges with a reply", r.ok());
  const mine2 = await json(await C("/api/client/requests"));
  check("client sees the reply", mine2.requests[0].status === "ACKNOWLEDGED" && mine2.requests[0].response === "Booked two guards.");
  check("client can't use the admin requests API", [401, 403].includes((await C("/api/client-requests")).status()) && [401, 403].includes((await C(`/api/client-requests/${req.id}`, { method: "PATCH", data: { status: "DONE" } })).status()));

  // ---- client B sees only their own
  const ctxB = await browser.newContext();
  const ub = await signIn(ctxB, emailB, pB.password);
  check("second client signs in", ub?.role === "CLIENT");
  const CB = (p, init) => ctxB.request.fetch(`${BASE}${p}`, init);
  const bInc = await json(await CB("/api/client/incidents"));
  const bReq = await json(await CB("/api/client/requests"));
  const bDocs = await json(await CB("/api/client/documents"));
  check("client B sees only client B's incidents, invoices and requests", bInc.incidents.length === 1 && bInc.incidents[0].id === d.incB.id && bDocs.invoices.length === 1 && bDocs.invoices[0].id === d.invB.id && bReq.requests.length === 0);
  check("client B can't fetch client A's incident photo", (await CB(`/api/client/incidents/${d.incA.id}/photo`)).status() === 404);

  // ---- other roles are refused, client users are kept out of other apps
  const adminApi = await Promise.all(["/api/client/me", "/api/client/overview", "/api/client/incidents", "/api/client/documents"].map(async (p) => (await A(p)).status()));
  check("admin sessions are refused by every client API", adminApi.every((s) => s === 401), adminApi.join(","));
  const ctxS = await browser.newContext();
  const us = await signIn(ctxS, `${tag}-sub@example.com`, "Sub-pass-123");
  check("subcontractor sessions are refused by the client API", us?.role === "SUBCONTRACTOR" && (await ctxS.request.get(`${BASE}/api/client/me`)).status() === 401);
  const sp = await ctxS.newPage();
  await sp.goto(`${BASE}/client`);
  check("a subcontractor opening /client goes to /portal", new URL(sp.url()).pathname === "/portal");
  const anon = await browser.newContext();
  const anonStatus = (await anon.request.get(`${BASE}/api/client/me`, { maxRedirects: 0 })).status();
  check("signed-out requests are refused (sent to sign in)", anonStatus === 401 || anonStatus === 307, String(anonStatus));
  const anonPage = await anon.newPage();
  await anonPage.goto(`${BASE}/client`);
  check("signed-out visitors to /client land on the login page", new URL(anonPage.url()).pathname === "/login");
  const clientAdminApi = await Promise.all(["/api/clients", "/api/settings", "/api/sites", "/api/guards", "/api/portal/me", "/api/m/me", `/api/clients/${d.cA.id}/users`].map(async (p) => (await C(p)).status()));
  check("client sessions are refused by admin, subcontractor and guard APIs", clientAdminApi.every((s) => s === 401 || s === 403), clientAdminApi.join(","));
  for (const p of ["/dashboard", "/clients", "/portal", "/m"]) {
    await page.goto(`${BASE}${p}`);
    check(`a client user opening ${p} is sent to /client`, new URL(page.url()).pathname === "/client", page.url());
  }

  // ---- disabling and resetting ends sessions; an inactive client is shut out
  await A(`/api/clients/${d.cA.id}/users/${pA.user.id}`, { method: "PATCH", data: { action: "disable" } });
  check("disabling a user ends their session", (await C("/api/client/me")).status() === 401);
  await A(`/api/clients/${d.cA.id}/users/${pA.user.id}`, { method: "PATCH", data: { action: "enable" } });
  check("re-enabling doesn't revive the old session", (await C("/api/client/me")).status() === 401);
  const reset = await json(await A(`/api/clients/${d.cA.id}/users/${pA.user.id}`, { method: "PATCH", data: { action: "reset" } }));
  const ctxA2 = await browser.newContext();
  check("old password no longer works after a reset", (await signIn(ctxA2, emailA, pA.password)) === null);
  check("new password works", (await signIn(ctxA2, emailA, reset.password))?.role === "CLIENT");
  await prisma.client.update({ where: { id: d.cB.id }, data: { active: false } });
  check("an inactive client's users are refused", (await CB("/api/client/me")).status() === 403);
  check("and can't sign in", (await signIn(await browser.newContext(), emailB, pB.password)) === null);
  r = await ctxA2.request.get(`${BASE}/api/client/overview`);
  check("errors never leak internals (valid request still fine)", r.ok());

  await browser.close();
}

main()
  .catch((e) => { console.error(e); results.push({ name: "script error", ok: false }); })
  .finally(async () => {
    await cleanup().catch((e) => { console.error("cleanup failed", e); results.push({ name: "cleanup", ok: false }); });
    const left = await prisma.client.count({ where: { name: { startsWith: TAG } } }) + await prisma.site.count({ where: { name: { startsWith: TAG } } }) + await prisma.guard.count({ where: { lastName: TAG } });
    check("cleanup removed everything the test created", left === 0, `${left} left`);
    await prisma.$disconnect();
    const failed = results.filter((x) => !x.ok).length;
    console.log(`\n${results.length - failed} passed, ${failed} failed`);
    process.exit(failed ? 1 : 0);
  });
