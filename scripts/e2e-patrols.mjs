// End-to-end check of patrols with sites, sub-sites and checkpoints against a
// running production build. Creates a client, two sites, three sub-sites,
// six checkpoints (QR, NFC by typed UID, GPS), a patrol and a guard in the
// seeded co_auswide company, runs the patrol on a phone-sized screen, and
// removes all of it at the end.
//
//   NEXTAUTH_URL=http://localhost:4100 npx next start -p 4100 > server.log 2>&1 &
//   BASE_URL=http://localhost:4100 SERVER_LOG=server.log node scripts/e2e-patrols.mjs
//
// Needs Playwright (PLAYWRIGHT_DIR, default the global install) and the
// server's log, where mock SMS sign-in codes are printed.
import { createRequire } from "node:module";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { PrismaClient } from "@prisma/client";

const require = createRequire(path.join(process.env.PLAYWRIGHT_DIR || "/opt/node-tools/node_modules", "noop.js"));
const { chromium } = require("playwright");

const BASE = process.env.BASE_URL || "http://localhost:4100";
const LOG = process.env.SERVER_LOG;
const SHOTS = process.env.SHOT_DIR || "/tmp";
const COMPANY = "co_auswide";
const ADMIN = { email: "info@auswidesecurityexperts.com.au", password: "Auswide@2016" };
const TAG = `E2E-PT-${Date.now().toString(36)}`;
const CODE = `T${Date.now().toString(36).slice(-5).toUpperCase()}`;
const GUARD_PHONE = "+61491570951";
const ALERT_PHONE = "+61491570990";
const NFC_UID = `04${randomBytes(6).toString("hex").toUpperCase()}`;
const GPS = { latitude: -37.8183, longitude: 144.9548 };
if (!LOG) throw new Error("Set SERVER_LOG to the server's log file.");

const prisma = new PrismaClient();
const results = [];
function check(name, ok, detail = "") {
  results.push({ name, ok });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  — ${detail}` : ""}`);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function json(res) { try { return await res.json(); } catch { return null; } }
async function until(fn, timeoutMs = 15_000) {
  for (const t = Date.now(); Date.now() - t < timeoutMs;) { const v = await fn(); if (v) return v; await sleep(250); }
  return null;
}

async function drainJobs(timeoutMs = 15_000) {
  const env = (() => { try { return fs.readFileSync(new URL("../.env", import.meta.url), "utf8"); } catch { return ""; } })();
  const secret = process.env.CRON_SECRET || /^CRON_SECRET="?([^"\n]*)"?/m.exec(env)?.[1];
  for (let t = Date.now(), nudged = false; Date.now() - t < timeoutMs;) {
    const pending = await prisma.job.count({ where: { companyId: COMPANY, kind: "sms.send", dedupeKey: { startsWith: "patrol:" }, status: { in: ["QUEUED", "RUNNING"] }, runAt: { lte: new Date() } } });
    if (!pending) return;
    if (!nudged && secret) { nudged = true; await fetch(`${BASE}/api/cron/jobs`, { method: "POST", headers: { authorization: `Bearer ${secret}` } }).catch(() => {}); }
    await sleep(200);
  }
}

async function csrf(ctx) { return (await json(await ctx.request.get(`${BASE}/api/auth/csrf`))).csrfToken; }
async function signInAdmin(ctx) {
  const r = await ctx.request.post(`${BASE}/api/auth/callback/credentials`, { form: { ...ADMIN, csrfToken: await csrf(ctx), json: "true" } });
  const s = await json(await ctx.request.get(`${BASE}/api/auth/session`));
  if (!r.ok() || !s?.user || s.user.role === "GUARD") throw new Error("admin sign-in failed");
}
async function codeFor(phone, sinceBytes) {
  for (let i = 0; i < 50; i++) {
    const buf = fs.readFileSync(LOG);
    // The log can be truncated or rewritten under us; then read it all.
    const text = buf.subarray(buf.length >= sinceBytes ? sinceBytes : 0).toString("utf8");
    const all = [...text.matchAll(new RegExp(`-> \\${phone}\\s+(\\d{6}) is your Vigilo sign-in code`, "g"))];
    if (all.length) return all[all.length - 1][1];
    await sleep(200);
  }
  throw new Error(`no sign-in code logged for ${phone}`);
}

const created = { guardId: null, clientId: null, siteIds: [], runId: null, alertSetting: undefined, otherCompanyId: null };

async function cleanup() {
  if (created.runId) {
    const jobs = (await prisma.patrolJob.findMany({ where: { runId: created.runId }, select: { id: true } })).map((j) => j.id);
    for (const id of jobs) await prisma.job.deleteMany({ where: { dedupeKey: { startsWith: `patrol:${id}:` } } });
    await prisma.patrolRun.deleteMany({ where: { id: created.runId, companyId: COMPANY } }); // jobs, scans, photos, alerts, route items cascade
  }
  if (created.siteIds.length) {
    await prisma.checkpoint.deleteMany({ where: { siteId: { in: created.siteIds }, companyId: COMPANY } });
    await prisma.site.deleteMany({ where: { id: { in: created.siteIds }, companyId: COMPANY } }); // zones cascade
  }
  if (created.clientId) await prisma.client.deleteMany({ where: { id: created.clientId, companyId: COMPANY } });
  if (created.guardId) {
    await prisma.smsLog.deleteMany({ where: { guardId: created.guardId } });
    await prisma.vehicleCheck.deleteMany({ where: { guardId: created.guardId } });
    await prisma.guard.deleteMany({ where: { id: created.guardId, companyId: COMPANY } });
  }
  await prisma.smsLog.deleteMany({ where: { toNumber: { in: [GUARD_PHONE, ALERT_PHONE] } } });
  await prisma.guardOtp.deleteMany({ where: { phone: GUARD_PHONE } }).catch(() => {});
  if (created.alertSetting === null) await prisma.setting.deleteMany({ where: { companyId: COMPANY, key: "attendance_alert_phones" } });
  else if (created.alertSetting !== undefined) await prisma.setting.update({ where: { companyId_key: { companyId: COMPANY, key: "attendance_alert_phones" } }, data: { value: created.alertSetting } });
  if (created.otherCompanyId) {
    await prisma.checkpoint.deleteMany({ where: { companyId: created.otherCompanyId } });
    await prisma.site.deleteMany({ where: { companyId: created.otherCompanyId } });
    await prisma.company.deleteMany({ where: { id: created.otherCompanyId } });
  }
}

async function main() {
  const browser = await chromium.launch();
  const admin = await browser.newContext({ viewport: { width: 1360, height: 900 } });
  await signInAdmin(admin);
  const A = (p, init) => admin.request.fetch(`${BASE}${p}`, init);

  // ---- setup: alert contact (added to whatever is there), a client and a guard
  const prior = await prisma.setting.findUnique({ where: { companyId_key: { companyId: COMPANY, key: "attendance_alert_phones" } } });
  created.alertSetting = prior ? prior.value : null;
  await prisma.setting.upsert({ where: { companyId_key: { companyId: COMPANY, key: "attendance_alert_phones" } }, update: { value: [prior?.value, ALERT_PHONE].filter(Boolean).join(",") }, create: { companyId: COMPANY, key: "attendance_alert_phones", value: ALERT_PHONE } });
  const client = await json(await A("/api/clients", { method: "POST", data: { name: `${TAG} Westgate Logistics` } }));
  created.clientId = client.id;
  await prisma.guardOtp.deleteMany({ where: { phone: GUARD_PHONE } }).catch(() => {});
  const stale = await prisma.guard.findFirst({ where: { companyId: COMPANY, phone: GUARD_PHONE } });
  if (stale) throw new Error(`a guard with ${GUARD_PHONE} already exists; remove it first`);
  const g = await json(await A("/api/guards", { method: "POST", data: { firstName: "Pat", lastName: TAG, phone: GUARD_PHONE } }));
  if (!g?.id) throw new Error(`create guard failed: ${JSON.stringify(g)}`);
  created.guardId = g.id;

  // ---- the wizard: details, 2 sites with 3 sub-sites, 6 checkpoints, review
  const page = await admin.newPage();
  await page.goto(`${BASE}/patrols/new`);
  await page.getByRole("heading", { name: "New patrol" }).waitFor();
  await page.fill("#code", CODE);
  await page.fill("#name", `${TAG} night patrol`);
  await page.fill("#rate", "120");
  await page.selectOption("#client", client.id);
  await page.getByRole("button", { name: "Next" }).click();

  const siteNames = [`${TAG} Westgate DC`, `${TAG} Westgate Yard`];
  for (const name of siteNames) {
    await page.getByRole("button", { name: "New site" }).click();
    await page.getByLabel("Site name").fill(name);
    await page.getByLabel("Site address").fill("1 Westgate St, Port Melbourne VIC");
    await page.getByRole("button", { name: "Create", exact: true }).click();
    const s = await until(() => prisma.site.findFirst({ where: { companyId: COMPANY, name } }));
    if (!s) throw new Error(`site ${name} wasn't created`);
    created.siteIds.push(s.id);
    await page.getByTestId(`site-setup-${s.id}`).waitFor();
  }
  const zonesWanted = [[0, "Building A", "Gate code 4321#"], [0, "Car park level 2", ""], [1, "Loading dock", ""]];
  for (const [i, name, notes] of zonesWanted) {
    await page.getByTestId(`site-setup-${created.siteIds[i]}`).getByRole("button", { name: "Add sub-site" }).click();
    const dlg = page.getByRole("dialog");
    await dlg.locator("#zn").fill(name);
    await dlg.locator("#zi").fill(`Check ${name.toLowerCase()}`);
    if (notes) await dlg.locator("#za").fill(notes);
    await dlg.getByRole("button", { name: "Save" }).click();
    await dlg.waitFor({ state: "detached" });
    await page.getByTestId(`site-setup-${created.siteIds[i]}`).getByText(name, { exact: true }).waitFor();
  }
  check("wizard creates 2 sites and 3 sub-sites", (await prisma.siteZone.count({ where: { siteId: { in: created.siteIds } } })) === 3);
  const listed = await page.getByTestId(`site-setup-${created.siteIds[0]}`).innerText();
  check("gate codes are masked in the sub-site list", !listed.includes("4321") && listed.includes("Access notes"));
  await page.getByRole("button", { name: "Next" }).click();

  const cps = [
    { site: 0, zone: "Building A", name: "Front entry", method: "QR" },
    { site: 0, zone: "Building A", name: "Server room", method: "NFC", uid: NFC_UID.match(/../g).join(":").toLowerCase() },
    { site: 0, zone: "Car park level 2", name: "Ramp", method: "GPS", lat: GPS.latitude, lng: GPS.longitude, radius: 60 },
    { site: 0, zone: "Car park level 2", name: "Stairwell", method: "QR" },
    { site: 1, zone: "Loading dock", name: "Dock door 3", method: "QR" },
    { site: 1, zone: "Loading dock", name: "Fuel bay", method: "QR" },
  ];
  for (const c of cps) {
    await page.getByTestId(`site-setup-${created.siteIds[c.site]}`).getByRole("button", { name: "Add checkpoint" }).click();
    const dlg = page.getByRole("dialog");
    await dlg.locator("#cn").fill(c.name);
    await dlg.locator("#cz").selectOption({ label: c.zone });
    await dlg.locator("#cm").selectOption(c.method);
    if (c.uid) await dlg.locator("#cu").fill(c.uid);
    if (c.lat) { await dlg.locator("#lat").fill(String(c.lat)); await dlg.locator("#lng").fill(String(c.lng)); await dlg.locator("#rad").fill(String(c.radius)); }
    await dlg.getByRole("button", { name: "Save" }).click();
    await dlg.waitFor({ state: "detached" });
  }
  await until(async () => (await page.getByTestId("route-list").locator("li").count()) === 6);
  // Reorder: move "Fuel bay" up one, above "Dock door 3".
  await page.getByTestId("route-list").locator("li").nth(5).getByRole("button", { name: "Move up" }).click();
  await page.getByRole("button", { name: "Next" }).click();
  await page.getByTestId("patrol-review").waitFor();
  await page.screenshot({ path: path.join(SHOTS, "pt-wizard-review.png"), fullPage: true });
  await page.getByRole("button", { name: "Create patrol" }).click();
  await page.waitForURL((u) => u.pathname === "/patrols", { timeout: 20_000 });
  const run = await prisma.patrolRun.findFirst({ where: { companyId: COMPANY, code: CODE }, include: { routeItems: { orderBy: { position: "asc" }, include: { checkpoint: true } }, sites: true } });
  created.runId = run?.id ?? null;
  const cpBy = Object.fromEntries((run?.routeItems ?? []).map((i) => [i.checkpoint.name, i.checkpoint]));
  check("patrol saved with 2 sites and 6 checkpoints in route order",
    run?.sites.length === 2 && run.routeItems.length === 6 && run.routeItems[4].checkpoint.name === "Fuel bay" && run.routeItems[5].checkpoint.name === "Dock door 3",
    run?.routeItems.map((i) => i.checkpoint.name).join(", "));
  check("NFC tag typed by hand is stored normalised", cpBy["Server room"]?.nfcUid === NFC_UID);
  check("every checkpoint has an unguessable QR token", Object.values(cpBy).every((c) => /^[A-Za-z0-9_-]{24}$/.test(c.qrCode ?? "")));

  // ---- QR label sheet
  const labels = await admin.newPage();
  await labels.goto(`${BASE}/patrols/sites/${created.siteIds[0]}/labels`);
  await labels.getByTestId("label-sheet").waitFor();
  await until(async () => (await labels.locator("[data-testid=qr-label] svg").count()) === 4);
  const labelText = await labels.getByTestId("label-sheet").innerText();
  check("QR label sheet prints one label per checkpoint with name, sub-site and short code",
    (await labels.locator("[data-testid=qr-label] svg").count()) === 4 && labelText.includes("Front entry") && labelText.includes("Building A") && labelText.includes(cpBy["Front entry"].qrCode.slice(0, 6).toUpperCase()));
  await labels.screenshot({ path: path.join(SHOTS, "pt-labels.png"), fullPage: true });
  await labels.close();

  // ---- a job for today, for the guard
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Australia/Melbourne" }).format(new Date());
  const jr = await A("/api/patrol-jobs", { method: "POST", data: { runId: run.id, date: today, guardId: created.guardId } });
  const job = await json(jr);
  check("job scheduled for the guard", jr.status() === 201 && job.routeOrder.length === 6);

  // ---- the guard, on a phone
  const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, geolocation: { ...GPS, accuracy: 10 }, permissions: ["geolocation"] });
  // Before signing in, a label link goes to sign-in and comes back.
  const anon = await phone.newPage();
  await anon.goto(`${BASE}/c/${cpBy["Front entry"].qrCode}`);
  check("label link signs the guard in first", anon.url().includes("/m/login") && decodeURIComponent(anon.url()).includes(`/m/scan?t=${cpBy["Front entry"].qrCode}`));
  const since = fs.statSync(LOG).size;
  await anon.fill("#phone", GUARD_PHONE.replace("+61", "0"));
  await anon.click("button[type=submit]");
  await anon.fill("#code", await codeFor(GUARD_PHONE, since));
  await anon.click("button[type=submit]");
  await anon.waitForURL((u) => u.pathname === "/m/scan", { timeout: 20_000 });
  await anon.getByTestId("scan-bad").waitFor();
  check("a label scanned before the patrol starts says to start it", (await anon.getByTestId("scan-bad").innerText()).includes("Start patrol"));
  await anon.close();

  const m = await phone.newPage();
  m.on("dialog", (d) => d.accept());
  await m.goto(`${BASE}/m/work/patrol/${job.id}`);
  await m.getByRole("button", { name: "Start patrol" }).click();
  await m.getByTestId("patrol-progress").waitFor();
  check("access notes shown to the guard during the job", (await m.getByTestId("access-notes").first().innerText()).includes("4321"));
  check("checkpoints grouped by site and sub-site", (await m.getByText(`${siteNames[0]} · Building A`).count()) === 1 && (await m.getByText(`${siteNames[1]} · Loading dock`).count()) === 1);
  const nfcButton = await m.getByTestId("nfc-button").isDisabled();
  check("no Web NFC in this browser: NFC button off with a QR fallback explained", nfcButton && (await m.getByTestId("nfc-unsupported").count()) === 1);
  await m.screenshot({ path: path.join(SHOTS, "pt-guard-start.png"), fullPage: true });

  // 1. QR: the phone camera opens the label's /c/<token> link.
  const q = await phone.newPage();
  await q.goto(`${BASE}/c/${cpBy["Front entry"].qrCode}`);
  await q.getByTestId("scan-ok").waitFor();
  await q.screenshot({ path: path.join(SHOTS, "pt-qr-scan.png") });
  await q.close();
  const s1 = await prisma.patrolScan.findFirst({ where: { jobId: job.id, stopId: cpBy["Front entry"].id } });
  check("QR label link records the scan on the active job", s1?.status === "SCANNED" && s1.method === "QR" && s1.zoneName === "Building A" && s1.lat !== null);

  // 2. NFC: what the phone sends after reading the tag (serial number as Web NFC gives it).
  const nr = await phone.request.post(`${BASE}/api/m/patrol/scan`, { data: { method: "NFC", nfcUid: NFC_UID.match(/../g).join(":").toLowerCase(), lat: GPS.latitude, lng: GPS.longitude, accuracy: 12, opId: `nfc${Date.now()}` } });
  const nfc = await json(nr);
  check("NFC scan by tag UID", nr.ok() && nfc.checkpoint?.name === "Server room" && nfc.jobId === job.id);
  const dup = await json(await phone.request.post(`${BASE}/api/m/patrol/scan`, { data: { method: "NFC", nfcUid: NFC_UID } }));
  check("scanning the same tag again is ignored as a duplicate", dup?.duplicate === true && (await prisma.patrolScan.count({ where: { jobId: job.id, stopId: cpBy["Server room"].id } })) === 1);

  // 3. GPS check-in from the job screen (location emulated at the checkpoint).
  await m.reload();
  await m.getByRole("button", { name: /Ramp/ }).click();
  await m.getByRole("button", { name: "Check in here" }).click();
  await m.getByText("Scanned Ramp").first().waitFor();
  const s3 = await prisma.patrolScan.findFirst({ where: { jobId: job.id, stopId: cpBy["Ramp"].id } });
  check("GPS check-in within the radius", s3?.method === "GPS" && s3.accuracyM === 10);

  // 4. Manual check-in with a reason (flagged).
  await m.getByRole("button", { name: /Stairwell/ }).click();
  await m.getByRole("button", { name: "Can't scan" }).click();
  await m.getByPlaceholder(/Why can't it be scanned/).fill("Label torn off the wall");
  await m.getByRole("button", { name: "Check in manually" }).click();
  await m.getByText("Scanned Stairwell").first().waitFor();
  const s4 = await prisma.patrolScan.findFirst({ where: { jobId: job.id, stopId: cpBy["Stairwell"].id } });
  check("manual check-in needs a reason and is flagged", s4?.method === "MANUAL" && s4.flags.includes("MANUAL") && s4.note === "Label torn off the wall");

  // 5. Offline: saved on the phone, sent once when back online.
  await phone.setOffline(true);
  await m.getByRole("button", { name: /Fuel bay/ }).click();
  await m.getByRole("button", { name: "Can't scan" }).click();
  await m.getByPlaceholder(/Why can't it be scanned/).fill("Tag behind locked cage");
  await m.getByRole("button", { name: "Check in manually" }).click();
  await m.getByTestId("queued-scans").waitFor();
  const queued = await m.evaluate((id) => JSON.parse(localStorage.getItem(`vigilo.patrol-queue.${id}`) || "[]"), created.guardId);
  check("offline scan is kept on the phone", queued.length === 1 && (await prisma.patrolScan.count({ where: { jobId: job.id, stopId: cpBy["Fuel bay"].id } })) === 0);
  await phone.setOffline(false);
  await m.evaluate(() => window.dispatchEvent(new Event("online")));
  const s5 = await until(() => prisma.patrolScan.findFirst({ where: { jobId: job.id, stopId: cpBy["Fuel bay"].id } }));
  const replay = await json(await phone.request.post(`${BASE}/api/m/patrol/sync`, { data: queued.map((x) => x.body) }));
  check("offline scan replayed once (a second replay is a duplicate)",
    s5?.flags.includes("OFFLINE") && replay?.results?.[0]?.status === "duplicate" && (await prisma.patrolScan.count({ where: { jobId: job.id, stopId: cpBy["Fuel bay"].id } })) === 1,
    JSON.stringify(replay?.results));

  // 6. Another company's checkpoint token is refused.
  const other = await prisma.company.create({ data: { name: `${TAG} Other Co`, slug: `${TAG.toLowerCase()}-other` } });
  created.otherCompanyId = other.id;
  const os = await prisma.site.create({ data: { companyId: other.id, name: "Other site", address: "x" } });
  const ocp = await prisma.checkpoint.create({ data: { companyId: other.id, siteId: os.id, name: "Other checkpoint", method: "QR", qrCode: randomBytes(18).toString("base64url"), nfcUid: NFC_UID } });
  const xr = await phone.request.post(`${BASE}/api/m/patrol/scan`, { data: { method: "QR", qrToken: ocp.qrCode, jobId: job.id } });
  const xp = await phone.newPage();
  await xp.goto(`${BASE}/c/${ocp.qrCode}`);
  await xp.getByTestId("scan-bad").waitFor();
  await xp.close();
  check("another company's QR token is refused", xr.status() === 404 && (await prisma.patrolScan.count({ where: { jobId: job.id } })) === 5);

  // 7. Finish with "Dock door 3" not scanned: missed, managers alerted by SMS.
  await m.reload();
  await m.getByRole("button", { name: /Finish patrol/ }).click();
  await m.getByText("This patrol is closed").waitFor();
  await m.screenshot({ path: path.join(SHOTS, "pt-guard-done.png"), fullPage: true });
  const closed = await prisma.patrolJob.findUnique({ where: { id: job.id }, include: { scans: true, alerts: true } });
  const missed = closed.scans.find((s) => s.stopId === cpBy["Dock door 3"].id);
  check("finishing records the unscanned checkpoint as missed", closed.status === "PARTIAL" && missed?.status === "MISSED" && missed.flags.includes("AUTO_MISSED"));
  await drainJobs();
  const sms = await until(() => prisma.smsLog.findFirst({ where: { toNumber: ALERT_PHONE, body: { contains: CODE } }, orderBy: { receivedAt: "desc" } }));
  check("missed checkpoint alert texted to managers (once)", Boolean(sms?.body.includes("Dock door 3")) && closed.alerts.length === 1 && (await prisma.smsLog.count({ where: { toNumber: ALERT_PHONE, body: { contains: CODE } } })) === 1, sms?.body);

  // ---- the job report
  await page.goto(`${BASE}/patrols/jobs/${job.id}`);
  await page.getByTestId("job-timeline").waitFor();
  const timeline = await page.getByTestId("job-timeline").innerText();
  check("job report shows each checkpoint with method, flags and location",
    (await page.getByTestId("timeline-row").count()) === 6 && timeline.includes("QR code") && timeline.includes("NFC tag") && timeline.includes("GPS") && timeline.includes("Manual") && timeline.includes("Sent later") && timeline.includes("Not scanned") && /-37\.81/.test(timeline));
  check("job report lists the alert", (await page.getByTestId("job-alerts").innerText()).includes("Missed checkpoints"));
  check("job report counts", (await page.getByTestId("job-scanned").innerText()).trim() === "5/6");
  await page.screenshot({ path: path.join(SHOTS, "pt-job-report.png"), fullPage: true });

  const rep = await json(await A(`/api/patrol-reports?from=${today}&to=${today}&clientId=${client.id}`));
  const c = rep?.clients?.[0];
  check("patrol report per client", c?.jobs === 1 && c.scanned === 5 && c.missed === 1 && c.completionPct === 83.3 && c.missedCheckpoints[0]?.name === "Dock door 3", JSON.stringify(c && { jobs: c.jobs, scanned: c.scanned, missed: c.missed, pct: c.completionPct }));
  const jobs = await json(await A(`/api/patrol-jobs?from=${today}&to=${today}`));
  const row = jobs.jobs.find((j) => j.id === job.id);
  check("billable amount is pro-rata for a partial patrol", row?.billable === 100, String(row?.billable));
  await page.goto(`${BASE}/patrols?tab=report`);
  await page.getByTestId("patrol-report").waitFor();
  check("report tab renders", true);

  await browser.close();
}

let failed = false;
try {
  await main();
} catch (e) {
  failed = true;
  console.error("ERROR", e);
} finally {
  await cleanup().catch((e) => { failed = true; console.error("cleanup failed", e); });
  const left = await prisma.site.count({ where: { name: { startsWith: TAG } } }) + await prisma.guard.count({ where: { lastName: TAG } }) + await prisma.patrolRun.count({ where: { code: CODE, companyId: COMPANY } });
  console.log(`cleanup: ${left === 0 ? "all test data removed" : `${left} test records left behind`}`);
  await prisma.$disconnect();
}
const bad = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - bad}/${results.length} checks passed`);
process.exit(failed || bad ? 1 : 0);
