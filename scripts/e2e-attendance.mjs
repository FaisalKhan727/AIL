// End-to-end check of staff-app attendance against a running production
// build: geofenced GPS clock-in (flag and block modes), the site kiosk's QR
// clock-in, breaks, offline clock-out with later sync, and "fix my times".
// Creates its own site, roster, shifts and employee in the seeded
// co_auswide company, and removes all of it (and restores settings) at the end.
//
//   npx next build
//   NEXTAUTH_URL=http://localhost:3300 npx next start -p 3300 > server.log 2>&1 &
//   BASE_URL=http://localhost:3300 SERVER_LOG=server.log node scripts/e2e-attendance.mjs
//
// Needs Playwright (PLAYWRIGHT_DIR, default the global install) and the
// server's log, where mock SMS sign-in codes are printed.
import { createRequire } from "node:module";
import { createHmac, randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { PrismaClient } from "@prisma/client";

const require = createRequire(path.join(process.env.PLAYWRIGHT_DIR || "/opt/node-tools/node_modules", "noop.js"));
const { chromium } = require("playwright");

const BASE = process.env.BASE_URL || "http://localhost:3300";
const LOG = process.env.SERVER_LOG;
const SHOTS = process.env.SHOT_DIR || "/tmp";
const COMPANY = "co_auswide";
const ADMIN = { email: "info@auswidesecurityexperts.com.au", password: "Auswide@2016" };
const TAG = `E2E-AT-${Date.now().toString(36)}`;
const PHONE = "+61491570921";
const SITE = { lat: -37.8235, lng: 144.958 }; // Crown, Southbank
const FAR = { lat: -37.8183, lng: 144.9671 }; // Flinders St Station, ~1 km away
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

async function signInAdmin(ctx) {
  const r = await ctx.request.post(`${BASE}/api/auth/callback/credentials`, { form: { ...ADMIN, csrfToken: await csrf(ctx), json: "true" } });
  const s = await json(await ctx.request.get(`${BASE}/api/auth/session`));
  if (!r.ok() || !s?.user || s.user.role === "GUARD") throw new Error("admin sign-in failed");
}

async function codeFor(phone, sinceBytes) {
  for (let i = 0; i < 50; i++) {
    const text = fs.readFileSync(LOG).subarray(sinceBytes).toString("utf8");
    const re = new RegExp(`-> \\${phone}\\s+(\\d{6}) is your Vigilo sign-in code`, "g");
    const all = [...text.matchAll(re)];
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
  const code = await codeFor(phone, since);
  await page.fill("#code", code);
  await page.click("button[type=submit]");
  await page.waitForURL((u) => u.pathname === "/m", { timeout: 20_000 });
  return page;
}

const created = { guardId: null, siteId: null, rosterId: null, setting: undefined };

async function cleanup() {
  const shiftIds = created.rosterId ? (await prisma.shift.findMany({ where: { rosterId: created.rosterId }, select: { id: true } })).map((s) => s.id) : [];
  await prisma.shiftChange.deleteMany({ where: { OR: [{ rosterId: created.rosterId ?? "-" }, { shiftId: { in: shiftIds } }] } });
  if (created.rosterId) await prisma.roster.deleteMany({ where: { id: created.rosterId, companyId: COMPANY } }); // shifts, breaks, adjustments cascade
  if (created.guardId) {
    await prisma.adjustmentRequest.deleteMany({ where: { guardId: created.guardId } });
    await prisma.smsLog.deleteMany({ where: { guardId: created.guardId } });
    await prisma.guard.deleteMany({ where: { id: created.guardId, companyId: COMPANY } });
  }
  await prisma.guardOtp.deleteMany({ where: { phone: PHONE } }).catch(() => {});
  if (created.siteId) await prisma.site.deleteMany({ where: { id: created.siteId, companyId: COMPANY } });
  if (created.setting === null) await prisma.setting.deleteMany({ where: { companyId: COMPANY, key: "geofence_mode" } });
  else if (created.setting !== undefined) await prisma.setting.update({ where: { companyId_key: { companyId: COMPANY, key: "geofence_mode" } }, data: { value: created.setting } });
}

/** A confirmed, published shift for the test employee, running now (or as given). */
async function mkShift(startOffsetMin = -10, hours = 4, extra = {}) {
  const startAt = new Date(Date.now() + startOffsetMin * 60_000);
  return prisma.shift.create({
    data: {
      rosterId: created.rosterId, siteId: created.siteId, guardId: created.guardId, companyId: COMPANY,
      startAt, endAt: new Date(startAt.getTime() + hours * 3_600_000),
      status: "CONFIRMED", confirmedAt: new Date(), publishedAt: new Date(),
      confirmCode: `AT${randomBytes(5).toString("hex")}`.toUpperCase(), ...extra,
    },
  });
}
const shiftRow = (id) => prisma.shift.findUnique({ where: { id }, include: { breaks: true } });

async function waitFor(fn, ms = 10_000) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v || Date.now() > end) return v;
    await sleep(250);
  }
}

async function main() {
  const browser = await chromium.launch();
  const admin = await browser.newContext();
  await signInAdmin(admin);
  const A = (p, init) => admin.request.fetch(`${BASE}${p}`, init);

  // ---- setup
  const prior = await prisma.setting.findUnique({ where: { companyId_key: { companyId: COMPANY, key: "geofence_mode" } } });
  created.setting = prior ? prior.value : null;
  const setMode = (v) => A("/api/settings", { method: "PATCH", data: { geofence_mode: v } });
  check("admin can set geofence_mode", (await setMode("flag")).ok());
  check("bad geofence_mode refused", (await setMode("sometimes")).status() === 400);

  const site = await json(await A("/api/sites", { method: "POST", data: { name: `${TAG} Crown Casino`, address: "8 Whiteman St, Southbank VIC" } }));
  created.siteId = site.id;
  const patched = await A(`/api/sites/${site.id}`, { method: "PATCH", data: { latitude: SITE.lat, longitude: SITE.lng, geofenceM: 200 } });
  check("site coordinates saved", patched.ok() && (await json(patched)).latitude === SITE.lat);
  const g = await json(await A("/api/guards", { method: "POST", data: { firstName: "Ava", lastName: TAG, phone: PHONE } }));
  if (!g?.id) throw new Error(`create guard failed: ${JSON.stringify(g)}`);
  created.guardId = g.id;
  // Dates in the company's timezone, not UTC (UTC is yesterday until 10-11am in Melbourne).
  const melb = (t) => new Intl.DateTimeFormat("en-CA", { timeZone: "Australia/Melbourne", year: "numeric", month: "2-digit", day: "2-digit" }).format(t);
  const today = melb(new Date());
  const later = melb(new Date(Date.now() + 3 * 86_400_000));
  const roster = await json(await A("/api/rosters", { method: "POST", data: { name: TAG, startDate: today, endDate: later } }));
  created.rosterId = roster.id;

  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, permissions: ["geolocation"], geolocation: { latitude: SITE.lat, longitude: SITE.lng, accuracy: 15 } });
  ctx.on("page", (p) => p.on("dialog", (d) => d.accept()));
  const page = await signInGuardUi(ctx, PHONE);
  page.on("dialog", (d) => d.accept().catch(() => {}));
  const home = async () => { await page.goto(`${BASE}/m`); await page.waitForSelector("text=Hi Ava"); };
  const toastText = () => page.locator("[role=status]").last().innerText().catch(() => "");

  // ---- 1. GPS clock-in on site (flag mode), breaks, clock-out sets breakMins
  const s1 = await mkShift(-10, 4, { breakMins: 30 });
  await home();
  check("location notice shown before clock-in", await page.getByTestId("location-notice").first().isVisible());
  check("notice wording", (await page.getByTestId("location-notice").first().innerText()).includes("It isn't tracked during the shift"));
  await page.getByRole("button", { name: "Clock in", exact: true }).click();
  let r1 = await waitFor(async () => { const s = await shiftRow(s1.id); return s.clockInAt ? s : null; });
  check("GPS clock-in on site succeeds", r1 && r1.clockInMethod === "GPS" && r1.offSite === false && r1.clockInDistanceM !== null && r1.clockInDistanceM < 50, `distance ${r1?.clockInDistanceM} m`);
  await page.getByRole("button", { name: "Start break" }).click();
  await page.getByTestId("on-break").waitFor();
  check("break started in app", (await prisma.shiftBreak.count({ where: { shiftId: s1.id, endAt: null, source: "APP" } })) === 1);
  await page.getByRole("button", { name: "End break" }).click();
  await page.getByRole("button", { name: "Start break" }).waitFor();
  const b = await prisma.shiftBreak.findFirst({ where: { shiftId: s1.id } });
  check("break ended in app", Boolean(b?.endAt));
  // Make the recorded break 17 minutes long (as if taken earlier in the shift).
  await prisma.shift.update({ where: { id: s1.id }, data: { clockInAt: new Date(Date.now() - 40 * 60_000) } });
  await prisma.shiftBreak.update({ where: { id: b.id }, data: { startAt: new Date(Date.now() - 25 * 60_000), endAt: new Date(Date.now() - 8 * 60_000) } });
  await home();
  check("breaks shown on the shift", (await page.getByTestId("break-summary").innerText()).includes("17 min"));
  await page.getByRole("button", { name: "Clock out", exact: true }).click();
  r1 = await waitFor(async () => { const s = await shiftRow(s1.id); return s.clockOutAt ? s : null; });
  check("clock-out replaces rostered break with recorded breaks", r1?.breakMins === 17, `breakMins ${r1?.breakMins} (rostered 30)`);
  check("clock-out recorded by GPS", r1?.clockOutMethod === "GPS" && r1?.status === "WORKED");

  // ---- 2. far away, flag mode: allowed but flagged
  const s2 = await mkShift(-5, 4);
  await ctx.setGeolocation({ latitude: FAR.lat, longitude: FAR.lng, accuracy: 20 });
  await home();
  await page.getByRole("button", { name: "Clock in", exact: true }).click();
  const r2 = await waitFor(async () => { const s = await shiftRow(s2.id); return s.clockInAt ? s : null; });
  check("far away (flag mode) clocks in but is flagged off site", r2?.offSite === true && r2.clockInDistanceM > 800, `distance ${r2?.clockInDistanceM} m`);
  await page.waitForTimeout(300);
  check("guard told it was recorded off site", (await toastText()).includes("off site"));
  const ts = await json(await A(`/api/timesheets?start=${today}&end=${today}`));
  const t2 = ts?.timesheets?.find?.((t) => t.id === s2.id) ?? (Array.isArray(ts) ? ts.find((t) => t.id === s2.id) : null);
  check("timesheet API shows OFF_SITE flag and attendance fields", t2 && t2.offSite === true && t2.flags.some((f) => f.code === "OFF_SITE") && Array.isArray(t2.breaks));
  const t1 = ts?.timesheets?.find?.((t) => t.id === s1.id);
  check("timesheet API includes recorded breaks", t1 && t1.breaks.length === 1 && t1.breaks[0].mins === 17 && t1.breakMins === 17);
  await page.getByRole("button", { name: "Clock out", exact: true }).click();
  await waitFor(async () => (await shiftRow(s2.id)).clockOutAt);

  // ---- 3. far away, block mode: refused; on site: allowed
  await setMode("block");
  const s3 = await mkShift(-5, 4);
  await home();
  await page.getByRole("button", { name: "Clock in", exact: true }).click();
  await page.getByText(`from ${TAG} Crown Casino`).first().waitFor({ timeout: 10_000 }).catch(() => {});
  const msg = await toastText();
  check("far away (block mode) refused with distance and site", /You're [\d.]+ k?m from E2E-AT-\w+ Crown Casino\. Clock in when you're on site, or ask your supervisor\./.test(msg), msg.replace(/\s+/g, " ").slice(0, 140));
  check("refused clock-in not recorded", !(await shiftRow(s3.id)).clockInAt);
  await ctx.setGeolocation({ latitude: SITE.lat, longitude: SITE.lng, accuracy: 15 });
  await page.getByRole("button", { name: "Clock in", exact: true }).click();
  const r3 = await waitFor(async () => { const s = await shiftRow(s3.id); return s.clockInAt ? s : null; });
  check("on site (block mode) clocks in", r3 && !r3.offSite);
  await setMode("flag");

  // ---- 4. offline clock-out, sent when back online
  await home();
  await page.getByRole("button", { name: "Clock out", exact: true }).waitFor();
  await ctx.setOffline(true);
  await page.getByRole("button", { name: "Clock out", exact: true }).click();
  await page.getByTestId("clocked-out-pending").waitFor({ timeout: 10_000 }).catch(() => {});
  const bannerText = await page.getByTestId("offline-banner").innerText().catch(() => "");
  check("offline clock-out saved on the phone", bannerText.includes("Saved on this phone, will send when you're back online"));
  await page.screenshot({ path: `${SHOTS}/e2e-attendance-offline.png` });
  const queued = await page.evaluate(() => {
    const k = Object.keys(localStorage).find((x) => x.startsWith("vigilo.attendance-queue."));
    return k ? JSON.parse(localStorage.getItem(k) || "[]") : [];
  });
  check("queued with device time and location", queued.length === 1 && queued[0].op === "clock-out" && typeof queued[0].lat === "number");
  check("nothing reached the server while offline", !(await shiftRow(s3.id)).clockOutAt);
  await ctx.setOffline(false);
  const r4 = await waitFor(async () => { const s = await shiftRow(s3.id); return s.clockOutAt ? s : null; }, 40_000);
  check("sync applies it when back online, marked offline", r4 && r4.recordedOffline === true && r4.clockOutMethod === "OFFLINE" && Math.abs(r4.clockOutAt.getTime() - new Date(queued[0].at).getTime()) < 1000);
  const again = await json(await ctx.request.post(`${BASE}/api/m/attendance/sync`, { data: queued }));
  check("replaying the same op is a duplicate, not applied twice", again?.results?.[0]?.status === "duplicate");
  const hist = await prisma.shiftChange.count({ where: { shiftId: s3.id, action: "CLOCK_OUT" } });
  check("history logged once", hist === 1);
  const stale = await json(await ctx.request.post(`${BASE}/api/m/attendance/sync`, { data: [{ id: "stale0000000", op: "clock-in", shiftId: s3.id, at: new Date(Date.now() - 13 * 3_600_000).toISOString() }] }));
  check("device times over 12 hours old refused", stale?.results?.[0]?.status === "rejected");

  // ---- 5. kiosk QR clock-in
  const k = await json(await A(`/api/sites/${site.id}/kiosk`, { method: "POST" }));
  check("kiosk set up", k?.configured && k.kioskPath?.startsWith("/kiosk/"));
  const siteGet = await json(await A(`/api/sites/${site.id}`));
  check("site API never returns the QR secret", siteGet && !("qrSecret" in siteGet) && siteGet.qrEnabled === true);
  const anon = await browser.newContext();
  const kiosk = await anon.newPage();
  await kiosk.goto(`${BASE}${k.kioskPath}`);
  await kiosk.getByTestId("kiosk-qr").locator("svg").waitFor({ timeout: 15_000 });
  check("kiosk page shows site name and a QR code (no sign-in)", (await kiosk.getByTestId("kiosk-site").innerText()).includes(TAG) && (await kiosk.getByTestId("kiosk-time").innerText()).length >= 8);
  await kiosk.screenshot({ path: `${SHOTS}/e2e-attendance-kiosk.png` });
  const link = await kiosk.getByTestId("kiosk-qr").getAttribute("data-link");
  const s5 = await mkShift(-5, 4);
  await page.goto(`${BASE}${link}`);
  await page.getByTestId("qr-success").waitFor({ timeout: 15_000 });
  const r5 = await shiftRow(s5.id);
  check("QR link clocks in", r5.clockInAt && r5.clockInMethod === "QR");
  const secret = (await prisma.site.findUnique({ where: { id: site.id } })).qrSecret;
  const oldWindow = Math.floor(Date.now() / 60_000) - 3;
  const expired = createHmac("sha256", secret).update(`${site.id}.${oldWindow}`).digest("base64url").slice(0, 10);
  await page.goto(`${BASE}/m/qr?s=${site.id}&c=${expired}`);
  await page.getByTestId("qr-error").waitFor({ timeout: 15_000 });
  check("expired code refused", (await page.getByTestId("qr-error").innerText()).includes("expired"));
  check("expired code changed nothing", !(await shiftRow(s5.id)).clockOutAt);
  const fresh = await json(await anon.request.get(`${BASE}/api/kiosk/${k.kioskPath.split("/").pop()}`));
  await page.goto(`${BASE}${fresh.path}`);
  await page.getByTestId("qr-success").waitFor({ timeout: 15_000 });
  check("second scan clocks out", (await page.getByTestId("qr-success").innerText()).includes("Clocked out") && (await shiftRow(s5.id)).clockOutMethod === "QR");
  const oldPath = k.kioskPath;
  await A(`/api/sites/${site.id}/kiosk`, { method: "POST" });
  check("rotating the kiosk retires the old link", (await anon.request.get(`${BASE}/api/kiosk/${oldPath.split("/").pop()}`)).status() === 404);
  await anon.close();

  // ---- 6. "Fix my times" on a past shift
  const y = Date.now() - 26 * 3_600_000;
  const s6 = await mkShift(-26 * 60, 6, { status: "WORKED", clockInAt: new Date(y + 5 * 60_000), workedStart: new Date(y + 5 * 60_000), clockInMethod: "GPS", clockOutAt: new Date(y + 5.5 * 3_600_000), workedEnd: new Date(y + 5.5 * 3_600_000), clockOutMethod: "GPS" });
  await page.goto(`${BASE}/m/shifts`);
  await page.getByRole("button", { name: /History/ }).click();
  await page.getByRole("button", { name: "Fix my times" }).first().click();
  await page.fill("textarea[name=reason]", "Forgot to clock out, left at the rostered finish");
  await page.fill("input[name=break]", "30");
  await page.getByRole("button", { name: "Send to office" }).click();
  await page.getByTestId("adjustment-status").first().waitFor({ timeout: 10_000 }).catch(() => {});
  const adj = await prisma.adjustmentRequest.findFirst({ where: { shiftId: s6.id } });
  check("adjustment request created PENDING", adj?.status === "PENDING" && adj.proposedBreakMins === 30 && adj.reason.startsWith("Forgot"));
  const list = await json(await ctx.request.get(`${BASE}/api/m/adjustments`));
  check("adjustment listed for the employee", list?.requests?.some((x) => x.id === adj?.id));
  const dup = await ctx.request.post(`${BASE}/api/m/adjustments`, { data: { shiftId: s6.id, proposedStart: new Date(y).toISOString(), proposedEnd: new Date(y + 6 * 3_600_000).toISOString(), proposedBreakMins: 0, reason: "again" } });
  check("second pending request refused", dup.status() === 409);
  await page.screenshot({ path: `${SHOTS}/e2e-attendance-shifts.png`, fullPage: true });

  // ---- service worker registered for /m
  const sw = await page.evaluate(async () => (await navigator.serviceWorker.getRegistration("/m"))?.scope ?? null);
  check("service worker registered with scope /m", sw === `${BASE}/m`);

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
  const left = await prisma.guard.count({ where: { lastName: { startsWith: "E2E-AT-" } } });
  const mode = await prisma.setting.findUnique({ where: { companyId_key: { companyId: COMPANY, key: "geofence_mode" } } });
  console.log(`cleanup: ${left === 0 ? "all test data removed" : `${left} test employees left behind`}; geofence_mode now ${mode ? mode.value : "unset"}`);
  await prisma.$disconnect();
}
const bad = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - bad}/${results.length} checks passed`);
process.exit(failed || bad ? 1 : 0);
