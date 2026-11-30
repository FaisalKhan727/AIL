// End-to-end check of supervisor inspections and client service reports
// against a running production build. Creates its own client, locations,
// staff, shifts, incidents, alarms, patrols and inspections in the seeded
// co_auswide company and removes all of it at the end.
//
//   NEXTAUTH_URL=http://localhost:3500 npx next start -p 3500 > server.log 2>&1 &
//   BASE_URL=http://localhost:3500 SERVER_LOG=server.log node scripts/e2e-inspections.mjs
//
// Needs Playwright (PLAYWRIGHT_DIR, default the global install) and the
// server's log, where mock SMS sign-in codes are printed.
import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { fromZonedTime, toZonedTime } from "date-fns-tz";

const require = createRequire(path.join(process.env.PLAYWRIGHT_DIR || "/opt/node-tools/node_modules", "noop.js"));
const { chromium } = require("playwright");

const BASE = process.env.BASE_URL || "http://localhost:3500";
const LOG = process.env.SERVER_LOG;
const SHOTS = process.env.SHOT_DIR || "/tmp";
const TZ = "Australia/Melbourne";
const COMPANY = "co_auswide";
const ADMIN = { email: "info@auswidesecurityexperts.com.au", password: "Auswide@2016" };
const TAG = `E2E-IN-${Date.now().toString(36)}`;
const PHONES = { sup: "+61491570911", guard: "+61491570912", plain: "+61491570913" };
const ALERT_PHONE = "+61491570919";
if (!LOG) throw new Error("Set SERVER_LOG to the server's log file.");

const prisma = new PrismaClient();
const results = [];
function check(name, ok, detail = "") {
  results.push({ name, ok });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  — ${detail}` : ""}`);
}

const pad = (n) => String(n).padStart(2, "0");
function localDate(offsetDays) {
  const z = toZonedTime(new Date(Date.now() + offsetDays * 86_400_000), TZ);
  return `${z.getFullYear()}-${pad(z.getMonth() + 1)}-${pad(z.getDate())}`;
}
const at = (day, hm) => fromZonedTime(`${day}T${hm}:00`, TZ);
const plusDay = (day) => { const d = new Date(`${day}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + 1); return d.toISOString().slice(0, 10); };
async function json(res) { try { return await res.json(); } catch { return null; } }
async function csrf(ctx) { return (await json(await ctx.request.get(`${BASE}/api/auth/csrf`))).csrfToken; }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 15_000) {
  const end = Date.now() + ms;
  for (;;) { const v = await fn(); if (v || Date.now() > end) return v; await sleep(250); }
}

async function signInAdmin(ctx) {
  const r = await ctx.request.post(`${BASE}/api/auth/callback/credentials`, { form: { ...ADMIN, csrfToken: await csrf(ctx), json: "true" } });
  const s = await json(await ctx.request.get(`${BASE}/api/auth/session`));
  if (!r.ok() || !s?.user || s.user.role === "GUARD") throw new Error("admin sign-in failed");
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

// A real 8x8 PNG (red square) for the photo upload.
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAEklEQVR4nGP4z8CAFTEMLQkAQ+Q/wR3oF0UAAAAASUVORK5CYII=", "base64");

const created = { guards: [], sites: [], clientId: null, rosterId: null, runId: null, incidents: [], alarms: [], templates: [], settings: {} };
async function saveSetting(key, value) {
  const prior = await prisma.setting.findUnique({ where: { companyId_key: { companyId: COMPANY, key } } });
  if (!(key in created.settings)) created.settings[key] = prior ? prior.value : null;
  await prisma.setting.upsert({ where: { companyId_key: { companyId: COMPANY, key } }, update: { value }, create: { companyId: COMPANY, key, value } });
}

async function cleanup() {
  const siteIds = created.sites;
  if (siteIds.length) await prisma.inspection.deleteMany({ where: { companyId: COMPANY, siteId: { in: siteIds } } }); // photos, actions cascade
  if (created.templates.length) await prisma.inspectionTemplate.deleteMany({ where: { id: { in: created.templates }, companyId: COMPANY } });
  if (created.clientId) await prisma.serviceReport.deleteMany({ where: { companyId: COMPANY, clientId: created.clientId } });
  if (created.runId) await prisma.patrolRun.deleteMany({ where: { id: created.runId, companyId: COMPANY } }); // stops, jobs, scans cascade
  await prisma.alarm.deleteMany({ where: { id: { in: created.alarms }, companyId: COMPANY } });
  await prisma.incident.deleteMany({ where: { id: { in: created.incidents }, companyId: COMPANY } });
  const shiftIds = created.rosterId ? (await prisma.shift.findMany({ where: { rosterId: created.rosterId }, select: { id: true } })).map((s) => s.id) : [];
  await prisma.shiftChange.deleteMany({ where: { OR: [{ rosterId: created.rosterId ?? "-" }, { shiftId: { in: shiftIds } }] } });
  await prisma.attendanceAlert.deleteMany({ where: { shiftId: { in: shiftIds } } });
  await prisma.smsLog.deleteMany({ where: { OR: [{ shiftId: { in: shiftIds } }, { guardId: { in: created.guards } }, { toNumber: ALERT_PHONE }] } });
  if (created.rosterId) await prisma.roster.deleteMany({ where: { id: created.rosterId, companyId: COMPANY } });
  if (created.guards.length) {
    await prisma.enrollment.deleteMany({ where: { guardId: { in: created.guards }, companyId: COMPANY } });
    await prisma.guard.deleteMany({ where: { id: { in: created.guards }, companyId: COMPANY } });
  }
  await prisma.guardOtp.deleteMany({ where: { phone: { in: Object.values(PHONES) } } }).catch(() => {});
  if (siteIds.length) await prisma.site.deleteMany({ where: { id: { in: siteIds }, companyId: COMPANY } });
  if (created.clientId) await prisma.client.deleteMany({ where: { id: created.clientId, companyId: COMPANY } });
  for (const [key, value] of Object.entries(created.settings)) {
    if (value === null) await prisma.setting.deleteMany({ where: { companyId: COMPANY, key } });
    else await prisma.setting.update({ where: { companyId_key: { companyId: COMPANY, key } }, data: { value } });
  }
}

let refSeq = 0;
async function nextRef(model) {
  const last = await prisma[model].findFirst({ where: { companyId: COMPANY }, orderBy: { ref: "desc" }, select: { ref: true } });
  return (last?.ref ?? 4000) + 1 + refSeq++;
}

async function main() {
  const browser = await chromium.launch();
  const admin = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  await signInAdmin(admin);
  const A = (p, init) => admin.request.fetch(`${BASE}${p}`, init);

  // ---- seed: settings, client, locations, staff
  await saveSetting("attendance_alert_phones", ALERT_PHONE);
  await saveSetting("late_grace_mins", "10");
  const client = await prisma.client.create({ data: { companyId: COMPANY, name: `${TAG} Harbour Retail`, slaAlarmMins: 15, slaPatrolPct: 90 } });
  created.clientId = client.id;
  const siteA = await prisma.site.create({ data: { companyId: COMPANY, clientId: client.id, name: `${TAG} Alpha Mall`, address: "1 Collins St, Melbourne VIC" } });
  const siteB = await prisma.site.create({ data: { companyId: COMPANY, clientId: client.id, name: `${TAG} Bravo Depot`, address: "2 Dock Rd, Port Melbourne VIC" } });
  created.sites.push(siteA.id, siteB.id);
  const mkGuard = async (firstName, phone) => {
    const r = await A("/api/guards", { method: "POST", data: { firstName, lastName: TAG, phone } });
    const g = await json(r);
    if (!r.ok()) throw new Error(`create guard failed: ${JSON.stringify(g)}`);
    created.guards.push(g.id);
    return g;
  };
  const sup = await mkGuard("Sam", PHONES.sup);
  const grd = await mkGuard("Gus", PHONES.guard);
  const plain = await mkGuard("Nia", PHONES.plain);
  const roster = await prisma.roster.create({ data: { companyId: COMPANY, name: TAG, startDate: new Date(`${localDate(-12)}T00:00:00Z`), endDate: new Date(`${localDate(2)}T00:00:00Z`), status: "PUBLISHED", publishedAt: new Date() } });
  created.rosterId = roster.id;
  const mkShift = (d) => prisma.shift.create({
    data: { rosterId: roster.id, companyId: COMPANY, confirmCode: `${TAG}-${randomBytes(6).toString("hex")}`, publishedAt: new Date(), status: "CONFIRMED", ...d },
  });

  // ---- 1. supervisor flag (console, employee edit form)
  const gpage = await admin.newPage();
  await gpage.goto(`${BASE}/guards/${sup.id}`);
  await gpage.getByRole("button", { name: "Edit", exact: true }).first().click();
  await gpage.getByLabel(/^Supervisor/).check();
  await gpage.getByRole("button", { name: "Save", exact: true }).click();
  check("supervisor flag saved from the employee form", Boolean(await until(async () => (await prisma.guard.findUnique({ where: { id: sup.id } })).isSupervisor)));
  const bad = await A(`/api/guards/${plain.id}`, { method: "PATCH", data: { isSupervisor: "yes" } });
  check("supervisor flag is validated", bad.status() === 400);
  await gpage.close();

  // ---- seed for the staff app: Sam rostered at Alpha today, Gus clocked in there now
  const now = new Date();
  await mkShift({ siteId: siteA.id, guardId: sup.id, startAt: new Date(now.getTime() - 3_600_000), endAt: new Date(now.getTime() + 5 * 3_600_000) });
  const gusNow = await mkShift({ siteId: siteA.id, guardId: grd.id, startAt: new Date(now.getTime() - 2 * 3_600_000), endAt: new Date(now.getTime() + 4 * 3_600_000), clockInAt: new Date(now.getTime() - 2 * 3_600_000), clockInMethod: "GPS" });

  // ---- 2. a non-supervisor is refused
  const ctxN = await browser.newContext({ viewport: { width: 390, height: 844 } });
  await signInGuardApi(ctxN, plain.phone);
  const nGet = await ctxN.request.get(`${BASE}/api/m/inspections`);
  const nPost = await ctxN.request.post(`${BASE}/api/m/inspections`, { data: { siteId: siteA.id, templateId: "x", answers: {} } });
  check("non-supervisor gets 403 from the inspection API", nGet.status() === 403 && nPost.status() === 403, `${nGet.status()} / ${nPost.status()}`);
  const nWork = await json(await ctxN.request.get(`${BASE}/api/m/work`));
  check("non-supervisor's Tasks page has no inspections entry", nWork?.isSupervisor === false);
  const np = await ctxN.newPage();
  await np.goto(`${BASE}/m/inspections`);
  check("non-supervisor sees the refusal in the app", await np.getByTestId("not-supervisor").waitFor({ timeout: 15_000 }).then(() => true, () => false));

  // ---- 3. supervisor inspects on a phone: online with a photo
  const ctxS = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  const page = await signInGuardUi(ctxS, sup.phone);
  await page.goto(`${BASE}/m/work`);
  check("supervisor's Tasks page links to inspections", await page.getByRole("link", { name: "Site inspections" }).waitFor({ timeout: 15_000 }).then(() => true, () => false));
  await page.getByRole("link", { name: "Site inspections" }).click();
  await page.waitForURL((u) => u.pathname === "/m/inspections");
  const siteOpt = await page.locator("#in-site option:checked").textContent();
  check("the location with the supervisor's shift today is preselected", siteOpt?.includes(siteA.name) && siteOpt.includes("your shift today"), siteOpt ?? "");
  await page.selectOption("#in-template", { label: "Static guard site inspection" });
  const guardOpts = await page.locator("#in-guard option").allTextContents();
  check("on-duty list shows the guard clocked in there", guardOpts.some((t) => t.includes(`Gus ${TAG}`)), guardOpts.join(" | "));
  await page.selectOption("#in-guard", { label: `Gus ${TAG}` });
  await page.getByRole("button", { name: "Start inspection" }).click();

  const answerAll = async (overrides = {}) => {
    const items = await page.locator("[data-testid^=item-]").evaluateAll((els) => els.map((e) => e.getAttribute("data-testid").slice(5)));
    for (const id of items) {
      const v = overrides[id];
      const card = page.getByTestId(`item-${id}`);
      if (id === "comments") { if (v) await card.locator("textarea").fill(v); continue; }
      if (id === "presentation") { await card.getByRole("button", { name: new RegExp(`^Score ${v ?? 4}:`) }).click(); continue; }
      await card.getByRole("button", { name: new RegExp(`^${v === "FAIL" ? "Fail" : "Pass"}:`) }).click();
    }
    return items;
  };
  const items = await answerAll({ comments: "All in order" });
  check("checklist shows the starter items on a phone", items.length === 12);
  await page.getByTestId("photo-input").setInputFiles({ name: "post.png", mimeType: "image/png", buffer: PNG });
  await page.getByAltText("Inspection photo 1").waitFor({ timeout: 10_000 });
  const live = await page.getByTestId("live-score").textContent();
  check("live score shown while filling in", /98%/.test(live ?? "") && /Pass/.test(live ?? ""), live ?? "");
  await page.screenshot({ path: `${SHOTS}/e2e-inspection-phone.png`, fullPage: true });
  await page.getByRole("button", { name: "Submit inspection" }).click();
  await page.getByTestId("inspection-done").waitFor({ timeout: 15_000 });
  const first = await prisma.inspection.findFirst({ where: { companyId: COMPANY, siteId: siteA.id, supervisorGuardId: sup.id }, include: { photos: true } });
  check("online inspection saved with score and result", first?.score === 98 && first.result === "PASS", first ? `${first.score} ${first.result}` : "none");
  check("inspected guard and shift recorded", first?.guardId === grd.id && first.shiftId === gusNow.id);
  check("photo stored as a JPEG with size", first?.photos.length === 1 && first.photos[0].mime === "image/jpeg" && first.photos[0].size === first.photos[0].data.length);
  check("a pass texts nobody", (await prisma.smsLog.count({ where: { toNumber: ALERT_PHONE } })) === 0);
  const huge = await ctxS.request.post(`${BASE}/api/m/inspections`, { data: { siteId: siteA.id, templateId: first.templateId, answers: {}, photos: [{ dataUrl: "data:application/pdf;base64,JVBERi0=" }] } });
  check("photo MIME is validated (and required items enforced)", huge.status() === 400);

  // ---- 4. offline: a FAIL with a critical item, queued and replayed once
  await page.getByRole("button", { name: "Start inspection" }).click();
  await answerAll({ "on-post": "FAIL", presentation: 3 });
  await page.getByLabel(/^Follow-up for Guard is on post/).fill("Brief the guard on post orders again");
  await ctxS.setOffline(true);
  await page.getByRole("button", { name: "Submit inspection" }).click();
  await page.getByText("Saved on this phone. It will be sent when you're back online.").waitFor({ timeout: 10_000 });
  const queued = await page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith("vigilo.inspection-queue.")).flatMap((k) => JSON.parse(localStorage.getItem(k) || "[]")));
  check("offline submission queued on the phone", queued.length === 1 && Boolean(queued[0].payload.clientOpId));
  check("queued inspection listed as waiting to send", await page.getByTestId("queued-inspections").isVisible());
  const opId = queued[0]?.payload.clientOpId;
  check("nothing reached the server while offline", (await prisma.inspection.count({ where: { companyId: COMPANY, clientOpId: opId } })) === 0);
  await ctxS.setOffline(false);
  const replayed = await until(() => prisma.inspection.findFirst({ where: { companyId: COMPANY, clientOpId: opId }, include: { actions: true } }), 40_000);
  check("queued inspection replayed when back online", Boolean(replayed));
  check("critical fail caps the result at FAIL", replayed?.result === "FAIL" && replayed.criticalFailed === true, replayed ? `${replayed.score}% ${replayed.result}` : "");
  check("follow-up action created from the failed item", replayed?.actions.length === 1 && replayed.actions[0].itemId === "on-post" && replayed.actions[0].status === "OPEN");
  await until(async () => !(await page.getByTestId("queued-inspections").isVisible().catch(() => false)), 10_000);
  check("queue emptied after the replay", (await page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith("vigilo.inspection-queue.")).flatMap((k) => JSON.parse(localStorage.getItem(k) || "[]")).length)) === 0);
  const again = await json(await ctxS.request.post(`${BASE}/api/m/inspections`, { data: queued[0].payload }));
  check("replaying the same submission again is a duplicate", again?.duplicate === true && again.id === replayed?.id);
  check("applied exactly once", (await prisma.inspection.count({ where: { companyId: COMPANY, clientOpId: opId } })) === 1);
  const sms = await until(() => prisma.smsLog.findFirst({ where: { toNumber: ALERT_PHONE } }), 10_000);
  check("FAIL texts the attendance alert numbers", Boolean(sms && sms.body.includes("inspection failed") && sms.body.includes(siteA.name) && sms.body.includes("Critical")), sms?.body?.split("\n")[0] ?? "");
  check("only one alert sent", (await prisma.smsLog.count({ where: { toNumber: ALERT_PHONE } })) === 1);

  // ---- 5. console: list, detail with photo, follow-up done, templates
  const list = await json(await A(`/api/inspections?siteId=${siteA.id}`));
  check("console list filters by location", list.inspections.length === 2 && list.inspections.every((r) => r.siteId === siteA.id));
  const fails = await json(await A(`/api/inspections?siteId=${siteA.id}&result=FAIL`));
  check("console list filters by result", fails.inspections.length === 1 && fails.inspections[0].offline === true);
  const photoRes = await A(`/api/inspections/${first.id}/photos/${first.photos[0].id}`);
  check("photo served to admins only", photoRes.ok() && photoRes.headers()["content-type"] === "image/jpeg" && (await ctxS.request.get(`${BASE}/api/inspections/${first.id}/photos/${first.photos[0].id}`)).status() === 403);
  const ip = await admin.newPage();
  await ip.goto(`${BASE}/inspections?open=${first.id}`);
  await ip.getByTestId("detail-photo").waitFor({ timeout: 10_000 });
  check("detail shows answers and photo", (await ip.getByTestId("detail-items").locator("li").count()) === 12 && (await ip.getByTestId("detail-photo").evaluate((img) => img.naturalWidth > 0)));
  await ip.keyboard.press("Escape");
  await ip.getByRole("tab", { name: /Follow-ups/ }).click();
  await ip.getByRole("button", { name: "Mark done" }).first().waitFor();
  const row = ip.getByRole("row").filter({ hasText: "Brief the guard on post orders again" });
  await row.getByRole("button", { name: "Mark done" }).click();
  const doneAct = await until(async () => { const a = await prisma.inspectionAction.findFirst({ where: { inspectionId: replayed.id } }); return a?.status === "DONE" ? a : null; });
  check("follow-up action marked done from the console", Boolean(doneAct?.doneAt && doneAct.doneBy));
  await ip.screenshot({ path: `${SHOTS}/e2e-inspection-console.png` });
  await ip.close();
  const add = await A(`/api/inspections/${replayed.id}/actions`, { method: "POST", data: { text: "Check radio batteries", assignee: "Ops", dueDate: localDate(-1) } });
  const acts = await json(await A(`/api/inspection-actions?status=OPEN`));
  check("follow-ups list flags overdue actions", add.ok() && acts.actions.some((a) => a.text === "Check radio batteries" && a.overdue));

  const tpls = await json(await A(`/api/inspection-templates`));
  const starter = tpls.find((t) => t.name === "Static guard site inspection" && t.builtin);
  const copy = await json(await A(`/api/inspection-templates`, { method: "POST", data: { copyFrom: starter.id, name: `${TAG} copy` } }));
  created.templates.push(copy.id);
  const items2 = [...starter.items.slice(0, 3), { id: "gate", text: "Gatehouse logbook signed", kind: "PASS_FAIL", required: true, critical: true }];
  const ed = await A(`/api/inspection-templates/${copy.id}`, { method: "PATCH", data: { name: `${TAG} gatehouse`, items: items2 } });
  const badEd = await A(`/api/inspection-templates/${copy.id}`, { method: "PATCH", data: { items: [{ id: "n", text: "Notes", kind: "TEXT", required: false, critical: true }] } });
  const ct = await prisma.inspectionTemplate.findUnique({ where: { id: copy.id } });
  check("templates can be copied and edited, with validation", ed.ok() && badEd.status() === 400 && ct.name === `${TAG} gatehouse` && ct.items.length === 4);

  // ---- 6. service report: seeded period D-10..D-4
  const from = localDate(-10), to = localDate(-4);
  const d = (n) => localDate(-10 + n);
  await mkShift({ siteId: siteA.id, guardId: grd.id, startAt: at(d(0), "08:00"), endAt: at(d(0), "16:00"), clockInAt: at(d(0), "08:05"), clockOutAt: at(d(0), "16:00"), status: "WORKED" });
  await mkShift({ siteId: siteA.id, guardId: grd.id, startAt: at(d(1), "08:00"), endAt: at(d(1), "16:00"), clockInAt: at(d(1), "08:25"), clockOutAt: at(d(1), "16:00"), status: "WORKED" });
  await mkShift({ siteId: siteB.id, guardId: grd.id, startAt: at(d(2), "20:00"), endAt: at(plusDay(d(2)), "04:00"), clockInAt: at(d(2), "19:55"), clockOutAt: at(plusDay(d(2)), "04:00"), status: "WORKED" });
  await mkShift({ siteId: siteB.id, guardId: null, startAt: at(d(3), "08:00"), endAt: at(d(3), "12:00"), status: "PENDING" });
  await mkShift({ siteId: siteA.id, guardId: plain.id, startAt: at(d(4), "08:00"), endAt: at(d(4), "14:00"), status: "NO_SHOW" });
  await mkShift({ siteId: siteA.id, guardId: plain.id, startAt: at(d(5), "08:00"), endAt: at(d(5), "16:00"), status: "CANCELLED" });
  // Outside the period (day after it ends): never counted.
  await mkShift({ siteId: siteA.id, guardId: grd.id, startAt: at(plusDay(to), "08:00"), endAt: at(plusDay(to), "16:00"), clockInAt: at(plusDay(to), "08:00"), clockOutAt: at(plusDay(to), "16:00"), status: "WORKED" });
  for (const [siteId, type, severity, day] of [[siteA.id, "Theft", "HIGH", d(1)], [siteA.id, "Trespassing", "LOW", d(2)], [siteB.id, "Theft", "MEDIUM", d(3)]]) {
    const inc = await prisma.incident.create({ data: { companyId: COMPANY, ref: await nextRef("incident"), siteId, type, severity, narrative: `${TAG} ${type} reported and handled by the guard on duty.`, occurredAt: at(day, "13:00") } });
    created.incidents.push(inc.id);
  }
  for (const [mins, day] of [[10, d(1)], [20, d(2)], [null, d(3)]]) {
    const t = at(day, "02:00");
    const al = await prisma.alarm.create({ data: { companyId: COMPANY, ref: await nextRef("alarm"), siteId: siteB.id, type: "Motion Detection", priority: "HIGH", status: "RESOLVED", triggeredAt: t, onSceneAt: mins === null ? null : new Date(t.getTime() + mins * 60_000), resolvedAt: new Date(t.getTime() + 40 * 60_000), verification: mins === null ? "FALSE_ALARM" : "GUARD_CONFIRMED" } });
    created.alarms.push(al.id);
  }
  const run = await prisma.patrolRun.create({ data: { companyId: COMPANY, code: "E2E", name: `${TAG} run`, clientId: client.id, stops: { create: [{ position: 1, name: "Front gate" }, { position: 2, name: "Loading dock" }] } }, include: { stops: true } });
  created.runId = run.id;
  const job = (day, status, scanned) => prisma.patrolJob.create({ data: { companyId: COMPANY, runId: run.id, date: new Date(`${day}T00:00:00Z`), guardId: grd.id, status, stopCount: 2, rate: 0, scans: { create: run.stops.slice(0, scanned).map((s) => ({ stopId: s.id, stopName: s.name, status: "SCANNED" })) } } });
  await job(d(1), "COMPLETED", 2);
  await job(d(2), "PARTIAL", 1);
  // An admin inspection carried out in the period (from the console API, dated then).
  const consoleInsp = await json(await A(`/api/inspections`, { method: "POST", data: {
    clientOpId: `${TAG}-console`.replace(/[^A-Za-z0-9_-]/g, ""), siteId: siteB.id, templateId: starter.id,
    startedAt: at(d(2), "21:00").toISOString(), completedAt: at(d(2), "21:20").toISOString(),
    answers: Object.fromEntries(starter.items.filter((i) => i.kind === "PASS_FAIL").map((i) => [i.id, { value: i.id === "uniform" ? "FAIL" : "PASS" }]).concat([["presentation", { value: 5 }]])),
  } }));
  check("admin can record an inspection from the console", consoleInsp?.result === "ATTENTION" && consoleInsp.score === 91, JSON.stringify(consoleInsp));

  const rep = await json(await A(`/api/service-reports?clientId=${client.id}&from=${from}&to=${to}`));
  const g = rep?.guarding;
  check("rostered vs delivered hours", g?.rosteredHours === 34 && g.deliveredHours === 23.58 && g.shifts === 5, `${g?.rosteredHours} / ${g?.deliveredHours} over ${g?.shifts}`);
  const bySite = Object.fromEntries((g?.bySite ?? []).map((s) => [s.siteId, s]));
  check("hours per location", bySite[siteA.id]?.rosteredHours === 22 && bySite[siteA.id]?.deliveredHours === 15.5 && bySite[siteB.id]?.rosteredHours === 12 && bySite[siteB.id]?.deliveredHours === 8.08);
  check("on-time start rate uses the grace setting", g?.onTime === 2 && g.late === 1 && g.noClockIn === 1 && g.starts === 4 && g.onTimePct === 50, `${g?.onTime}/${g?.starts} = ${g?.onTimePct}`);
  check("unfilled shifts and no-shows", g?.unfilled === 1 && g.noShows === 1);
  check("incidents by type and severity", rep.incidents.total === 3 && rep.incidents.byType[0].key === "Theft" && rep.incidents.byType[0].count === 2 && rep.incidents.bySeverity.length === 3 && rep.incidents.rows.every((r) => r.summary.length > 0));
  check("alarm response vs the client's SLA", rep.alarms.total === 3 && rep.alarms.attended === 2 && rep.alarms.withinSla === 1 && rep.alarms.withinSlaPct === 50 && rep.alarms.avgMins === 15 && rep.alarms.slaMins === 15);
  check("patrol completion vs the client's target", rep.patrols.scanned === 3 && rep.patrols.stops === 4 && rep.patrols.completionPct === 75 && rep.patrols.metSla === false && rep.patrols.slaPct === 90);
  check("inspections with scores (only those in the period)", rep.inspections.total === 1 && rep.inspections.avgScore === 91 && rep.inspections.attention === 1);
  const week = await json(await A(`/api/service-reports?clientId=${client.id}&period=week&date=${from}`));
  check("week period resolves to Monday-Sunday", Boolean(week?.from) && new Date(`${week.from}T12:00:00Z`).getUTCDay() === 1 && week.to > week.from);
  check("bad period refused", (await A(`/api/service-reports?clientId=${client.id}&from=${to}&to=${from}`)).status() === 400);

  const pp = await admin.newPage();
  await pp.goto(`${BASE}/print/service-reports/${client.id}?from=${from}&to=${to}`);
  const figR = await pp.getByTestId("fig-rostered").textContent(), figD = await pp.getByTestId("fig-delivered").textContent(), figO = await pp.getByTestId("fig-ontime").textContent();
  check("A4 print view shows the same figures", figR === "34.0" && figD === "23.6" && figO === "50%", `${figR} ${figD} ${figO}`);
  await pp.emulateMedia({ media: "print" });
  check("branding header still shows when printed", await pp.getByRole("heading", { name: "Service report" }).isVisible());
  await pp.pdf({ path: `${SHOTS}/e2e-service-report.pdf`, format: "A4" }).catch(() => {});
  await pp.close();

  // ---- 7. issue: frozen snapshot behind a public link
  const issued = await json(await A(`/api/service-reports`, { method: "POST", data: { clientId: client.id, from, to } }));
  check("issuing returns a token link", typeof issued?.url === "string" && /\/r\/[A-Za-z0-9_-]{40,}$/.test(issued.url));
  const later = await prisma.incident.create({ data: { companyId: COMPANY, ref: await nextRef("incident"), siteId: siteA.id, type: "Vandalism", severity: "LOW", narrative: `${TAG} late entry after issue`, occurredAt: at(d(3), "15:00") } });
  created.incidents.push(later.id);
  const anon = await browser.newContext();
  const pub = await anon.newPage();
  const res = await pub.goto(`${BASE}/r/${issued.token}`);
  const pubIncidents = await pub.getByTestId("fig-incidents").textContent().catch(() => null);
  check("public link opens without signing in", res?.status() === 200 && (await pub.getByTestId("service-report").isVisible()) && (await pub.content()).includes(client.name));
  check("issued report is frozen (later records don't change it)", pubIncidents === "3", `public ${pubIncidents}`);
  const live2 = await json(await A(`/api/service-reports?clientId=${client.id}&from=${from}&to=${to}`));
  check("the live report does include the later record", live2.incidents.total === 4);
  const unknown = await anon.request.get(`${BASE}/r/${randomBytes(32).toString("base64url")}`);
  const junk = await anon.request.get(`${BASE}/r/short`);
  check("unknown or malformed token 404s", unknown.status() === 404 && junk.status() === 404, `${unknown.status()} / ${junk.status()}`);
  const listed = await json(await A(`/api/service-reports/issued?clientId=${client.id}`));
  check("issued reports listed for the client", listed.length === 1 && listed[0].url.endsWith(issued.token));
  check("service report API is admin only", (await anon.request.get(`${BASE}/api/service-reports?clientId=${client.id}&from=${from}&to=${to}`, { maxRedirects: 0 })).status() !== 200 && (await ctxS.request.get(`${BASE}/api/service-reports?clientId=${client.id}&from=${from}&to=${to}`)).status() === 403);
  const sp = await admin.newPage();
  await sp.goto(`${BASE}/service-reports?clientId=${client.id}&from=${from}&to=${to}`);
  check("console service reports page shows the figures", (await sp.getByTestId("sr-rostered").textContent({ timeout: 15_000 })) === "34.0" && (await sp.getByTestId("sr-issued").locator("li").count()) === 1);
  await sp.screenshot({ path: `${SHOTS}/e2e-service-reports.png`, fullPage: true });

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
  const left = await prisma.inspection.count({ where: { siteId: { in: created.sites } } }) + await prisma.guard.count({ where: { lastName: TAG } }) + await prisma.client.count({ where: { name: { startsWith: TAG } } });
  console.log(left === 0 ? "cleanup: nothing left behind" : `cleanup: ${left} rows left`);
  await prisma.$disconnect();
}
const bad = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - bad}/${results.length} checks passed`);
process.exit(failed || bad ? 1 : 0);
