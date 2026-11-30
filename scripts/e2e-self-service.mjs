// End-to-end check of employee self-service against a running production
// build. Creates its own site, roster, shifts and three employees in the
// seeded co_auswide company, and removes all of it at the end.
//
//   NEXTAUTH_URL=http://localhost:3200 npx next start -p 3200 > server.log 2>&1 &
//   SERVER_LOG=server.log node scripts/e2e-self-service.mjs
//
// Needs Playwright (PLAYWRIGHT_DIR, default the global install) and the
// server's log, where mock SMS sign-in codes are printed.
import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";
import { PrismaClient } from "@prisma/client";
import { fromZonedTime, toZonedTime } from "date-fns-tz";

const require = createRequire(path.join(process.env.PLAYWRIGHT_DIR || "/opt/node-tools/node_modules", "noop.js"));
const { chromium } = require("playwright");

const BASE = process.env.BASE_URL || "http://localhost:3200";
const LOG = process.env.SERVER_LOG;
const SHOTS = process.env.SHOT_DIR || "/tmp";
const TZ = "Australia/Melbourne";
const COMPANY = "co_auswide";
const ADMIN = { email: "info@auswidesecurityexperts.com.au", password: "Auswide@2016" };
const TAG = `E2E-SS-${Date.now().toString(36)}`;
const PHONES = ["+61491570901", "+61491570902", "+61491570903"];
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
const at = (day, hm) => fromZonedTime(`${day}T${hm}:00`, TZ).toISOString();
const dow = (day) => new Date(`${day}T12:00:00Z`).getUTCDay();

async function json(res) { try { return await res.json(); } catch { return null; } }

// Texts such as shift offers are sent by background jobs (lib/jobs.ts). The
// server normally runs them straight away; this waits for the company's
// queue to empty, nudging the job endpoint in case inline running is off.
async function drainJobs(timeoutMs = 15_000) {
  const env = (() => { try { return fs.readFileSync(new URL("../.env", import.meta.url), "utf8"); } catch { return ""; } })();
  const secret = process.env.CRON_SECRET || /^CRON_SECRET="?([^"\n]*)"?/m.exec(env)?.[1];
  for (let t = Date.now(), nudged = false; Date.now() - t < timeoutMs;) {
    const pending = await prisma.job.count({ where: { companyId: COMPANY, status: { in: ["QUEUED", "RUNNING"] }, runAt: { lte: new Date() } } });
    if (!pending) return;
    if (!nudged && secret) { nudged = true; await fetch(`${BASE}/api/cron/jobs`, { method: "POST", headers: { authorization: `Bearer ${secret}` } }).catch(() => {}); }
    await new Promise((r) => setTimeout(r, 200));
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
    const text = fs.readFileSync(LOG).subarray(sinceBytes).toString("utf8");
    const re = new RegExp(`-> \\${phone}\\s+(\\d{6}) is your Vigilo sign-in code`, "g");
    const all = [...text.matchAll(re)];
    if (all.length) return all[all.length - 1][1];
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`no sign-in code logged for ${phone}`);
}

/** Sign in through the real /m/login screen. */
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

/** Same flow over HTTP (the login screen calls these endpoints). */
async function signInGuardApi(ctx, phone) {
  const since = fs.statSync(LOG).size;
  const r = await ctx.request.post(`${BASE}/api/m/otp`, { data: { phone } });
  if (!r.ok()) throw new Error(`otp request failed: ${r.status()}`);
  const code = await codeFor(phone, since);
  await ctx.request.post(`${BASE}/api/auth/callback/guard-otp`, { form: { phone, code, csrfToken: await csrf(ctx), json: "true" } });
  const s = await json(await ctx.request.get(`${BASE}/api/auth/session`));
  if (s?.user?.role !== "GUARD") throw new Error(`guard sign-in failed for ${phone}`);
}

const created = { guards: [], siteId: null, rosterId: null, setting: undefined };

async function cleanup() {
  const shiftIds = created.rosterId ? (await prisma.shift.findMany({ where: { rosterId: created.rosterId }, select: { id: true } })).map((s) => s.id) : [];
  await prisma.shiftChange.deleteMany({ where: { OR: [{ rosterId: created.rosterId ?? "-" }, { shiftId: { in: shiftIds } }] } });
  if (created.rosterId) await prisma.roster.deleteMany({ where: { id: created.rosterId, companyId: COMPANY } }); // shifts, offers, swaps cascade
  if (created.guards.length) {
    await prisma.smsLog.deleteMany({ where: { guardId: { in: created.guards } } });
    await prisma.guard.deleteMany({ where: { id: { in: created.guards }, companyId: COMPANY } }); // availability, leave cascade
  }
  await prisma.guardOtp.deleteMany({ where: { phone: { in: PHONES } } }).catch(() => {});
  if (created.siteId) await prisma.site.deleteMany({ where: { id: created.siteId, companyId: COMPANY } });
  if (created.setting === null) await prisma.setting.deleteMany({ where: { companyId: COMPANY, key: "open_shift_approval" } });
  else if (created.setting !== undefined) await prisma.setting.update({ where: { companyId_key: { companyId: COMPANY, key: "open_shift_approval" } }, data: { value: created.setting } });
}

async function main() {
  const browser = await chromium.launch();
  const admin = await browser.newContext();
  await signInAdmin(admin);
  const A = (p, init) => admin.request.fetch(`${BASE}${p}`, init);
  const post = (ctx, p, data) => ctx.request.post(`${BASE}${p}`, { data });

  // ---- setup
  const prior = await prisma.setting.findUnique({ where: { companyId_key: { companyId: COMPANY, key: "open_shift_approval" } } });
  created.setting = prior ? prior.value : null;
  await A("/api/settings", { method: "PATCH", data: { open_shift_approval: "false" } });

  const site = await json(await post(admin, "/api/sites", { name: `${TAG} Docklands`, address: "1 Harbour Esplanade, Docklands VIC" }));
  created.siteId = site.id;
  const people = [];
  for (const [i, phone] of PHONES.entries()) {
    const r = await post(admin, "/api/guards", { firstName: ["Ava", "Ben", "Cleo"][i], lastName: TAG, phone });
    const g = await json(r);
    if (!r.ok()) throw new Error(`create guard failed: ${JSON.stringify(g)}`);
    created.guards.push(g.id);
    people.push({ id: g.id, name: `${["Ava", "Ben", "Cleo"][i]} ${TAG}`, phone });
  }
  const [ava, ben, cleo] = people;
  const roster = await json(await post(admin, "/api/rosters", { name: TAG, startDate: localDate(0), endDate: localDate(20) }));
  created.rosterId = roster.id;
  await A(`/api/rosters/${roster.id}`, { method: "PATCH", data: { status: "PUBLISHED" } });
  const mkShift = async (day, from, to, guardId = null) => {
    const r = await post(admin, "/api/shifts", { rosterId: roster.id, siteId: site.id, guardId, startAt: at(day, from), endAt: at(day, to) });
    return { status: r.status(), body: await json(r) };
  };

  const ctxA = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const ctxB = await browser.newContext();
  const ctxC = await browser.newContext();
  const pageA = await signInGuardUi(ctxA, ava.phone);
  check("guard signs in through /m/login with the SMS code", pageA.url().endsWith("/m"));
  await signInGuardApi(ctxB, ben.phone);
  await signInGuardApi(ctxC, cleo.phone);

  // ---- 1. race for an open shift
  const d3 = localDate(3);
  const open1 = (await mkShift(d3, "10:00", "18:00")).body.shifts[0];
  const listA = await json(await ctxA.request.get(`${BASE}/api/m/open-shifts`));
  const listB = await json(await ctxB.request.get(`${BASE}/api/m/open-shifts`));
  check("open shift is listed for both employees", listA.shifts.some((s) => s.id === open1.id) && listB.shifts.some((s) => s.id === open1.id));
  const entry = listA.shifts.find((s) => s.id === open1.id);
  check("listing shows site, hours and warnings", entry?.site?.name === site.name && entry.hours === 8 && Array.isArray(entry.warnings), `warnings: ${entry?.warnings.join(" | ") || "none"}`);

  const [rA, rB] = await Promise.all([
    post(ctxA, `/api/m/open-shifts/${open1.id}`, { action: "claim" }),
    post(ctxB, `/api/m/open-shifts/${open1.id}`, { action: "claim" }),
  ]);
  const bodies = [await json(rA), await json(rB)];
  const wins = [rA, rB].filter((r) => r.status() === 200).length;
  const loserBody = bodies.find((b, i) => [rA, rB][i].status() !== 200);
  check("concurrent claims: exactly one succeeds", wins === 1, `statuses ${rA.status()} / ${rB.status()}`);
  check("the other is told someone else took it", loserBody?.error === "Someone else took this shift.", loserBody?.error);
  const filled = await prisma.shift.findUnique({ where: { id: open1.id } });
  const winner = rA.status() === 200 ? ava : ben;
  const loser = winner === ava ? ben : ava;
  const winnerCtx = winner === ava ? ctxA : ctxB;
  const loserCtx = winner === ava ? ctxB : ctxA;
  check("shift belongs to the winner, confirmed", filled.guardId === winner.id && filled.status === "CONFIRMED" && Boolean(filled.claimedAt));
  const offers = await prisma.shiftOffer.findMany({ where: { shiftId: open1.id } });
  check("claim recorded as an approved ShiftOffer", offers.some((o) => o.guardId === winner.id && o.status === "APPROVED"));
  check("claim logged in shift history", (await prisma.shiftChange.count({ where: { shiftId: open1.id, action: "CLAIM" } })) === 1);

  // ---- 1b. candidates and offer (restricted to our test employees)
  const d4 = localDate(4);
  const open2 = (await mkShift(d4, "09:00", "17:00")).body.shifts[0];
  const cand = await json(await A(`/api/shifts/${open2.id}/candidates`));
  const ours = cand.candidates.filter((c) => created.guards.includes(c.guardId));
  check("candidates returns our three employees with warnings and week hours", ours.length === 3 && ours.every((c) => Array.isArray(c.warnings) && typeof c.weekHours === "number"));
  const offer = await json(await post(admin, `/api/shifts/${open2.id}/offer`, { guardIds: created.guards }));
  check("offer texts every eligible employee", offer.offered === 3 && Array.isArray(offer.ineligible), JSON.stringify(offer));
  await drainJobs();
  const texted = await prisma.smsLog.count({ where: { guardId: { in: created.guards }, body: { startsWith: `Open shift: ${site.name}` } } });
  check("offer SMS logged for each", texted === 3);

  // ---- 1c. approval mode
  await A("/api/settings", { method: "PATCH", data: { open_shift_approval: "true" } });
  const req1 = await json(await post(ctxC, `/api/m/open-shifts/${open2.id}`, { action: "claim" }));
  check("with approval on, a claim becomes a request", req1?.status === "requested");
  check("shift stays open until approved", (await prisma.shift.findUnique({ where: { id: open2.id } })).guardId === null);
  let reqs = await json(await A("/api/requests"));
  const claim = reqs.claims.find((c) => c.shift.id === open2.id);
  check("manager sees the claim with conflicts", Boolean(claim) && Array.isArray(claim.conflicts));
  const appr = await A(`/api/requests/claims/${claim.id}`, { method: "POST", data: { action: "approve" } });
  const s2 = await prisma.shift.findUnique({ where: { id: open2.id } });
  check("approving fills the shift", appr.ok() && s2.guardId === cleo.id && s2.status === "CONFIRMED");
  await A("/api/settings", { method: "PATCH", data: { open_shift_approval: "false" } });

  // ---- 2. swap: winner -> loser, manager approves
  const col = await json(await winnerCtx.request.get(`${BASE}/api/m/swaps/colleagues?shiftId=${open1.id}`));
  check("swap colleague list includes the other employee", col.colleagues.some((c) => c.guardId === loser.id));
  const sw = await post(winnerCtx, "/api/m/swaps", { shiftId: open1.id, toGuardId: loser.id, reason: "Family thing" });
  const swBody = await json(sw);
  check("swap requested", sw.ok(), swBody?.error);
  const inbox = await json(await loserCtx.request.get(`${BASE}/api/m/swaps`));
  check("colleague sees the swap request", inbox.incoming.some((s) => s.id === swBody.id && s.named));
  const acc = await post(loserCtx, `/api/m/swaps/${swBody.id}`, { action: "accept" });
  check("colleague accepts", acc.ok());
  check("shift unchanged before manager approval", (await prisma.shift.findUnique({ where: { id: open1.id } })).guardId === winner.id);
  reqs = await json(await A("/api/requests"));
  check("manager sees the accepted swap", reqs.swaps.some((s) => s.id === swBody.id && s.status === "ACCEPTED"));
  const swAppr = await A(`/api/requests/swaps/${swBody.id}`, { method: "POST", data: { action: "approve" } });
  const s1 = await prisma.shift.findUnique({ where: { id: open1.id } });
  check("manager approval reassigns the shift", swAppr.ok() && s1.guardId === loser.id, (await json(swAppr))?.error);
  check("swap logged in history", (await prisma.shiftChange.count({ where: { shiftId: open1.id, action: "SWAP", summary: { startsWith: "Swap approved" } } })) === 1);
  const swapTexts = await prisma.smsLog.count({ where: { guardId: { in: [winner.id, loser.id] }, body: { contains: "approved" } } });
  check("both employees texted about the approval", swapTexts >= 2);

  // ---- 3. leave blocks rostering
  const d7 = localDate(7);
  const d8 = localDate(8);
  const rostered = await mkShift(d8, "08:00", "16:00", cleo.id);
  const preview = await json(await ctxC.request.get(`${BASE}/api/m/leave?from=${d7}&to=${d8}`));
  check("leave form warns about rostered shifts in the period", preview.clashes.length === 1);
  const lv = await json(await post(ctxC, "/api/m/leave", { type: "ANNUAL", startDate: d7, endDate: d8, note: "Holiday" }));
  check("leave requested", lv?.status === "PENDING" && lv.clashes.length === 1);
  reqs = await json(await A("/api/requests"));
  const lvReq = reqs.leave.find((l) => l.id === lv.id);
  check("manager sees the leave with the clashing shift", lvReq?.shifts.length === 1);
  const lvAppr = await A(`/api/requests/leave/${lv.id}`, { method: "POST", data: { action: "approve", openShifts: true } });
  const lvAB = await json(lvAppr);
  check("approving with the box ticked makes the shift open", lvAppr.ok() && lvAB.opened === 1 && (await prisma.shift.findUnique({ where: { id: rostered.body.shifts[0].id } })).guardId === null);
  const blocked = await mkShift(d7, "10:00", "18:00", cleo.id);
  check("conflict engine blocks rostering them on leave", blocked.status === 409 && /leave/i.test(blocked.body?.error ?? ""), blocked.body?.error);

  // ---- 4. availability shows as a warning when rostering
  const d10 = localDate(10);
  const weekly = [0, 1, 2, 3, 4, 5, 6].map((d) => ({ dayOfWeek: d, mode: d === dow(d10) ? "off" : "any" }));
  const av = await ctxB.request.put(`${BASE}/api/m/availability`, { data: { weekly, dates: [{ date: localDate(12), note: "Appointment" }] } });
  const avBody = await json(av);
  check("availability saved", av.ok() && avBody.weekly.find((d) => d.dayOfWeek === dow(d10))?.mode === "off" && avBody.dates.length === 1);
  const adminView = await json(await A(`/api/guards/${ben.id}/availability`));
  check("admin sees the same availability", adminView.weekly.find((d) => d.dayOfWeek === dow(d10))?.mode === "off");
  const warnShift = await mkShift(d10, "09:00", "17:00", ben.id);
  check("rostering on an unavailable day saves with a warning", warnShift.status === 201 && warnShift.body.warnings.some((w) => /unavailable/i.test(w)), warnShift.body?.warnings?.join(" | "));
  const oneOff = await mkShift(localDate(12), "09:00", "17:00", ben.id);
  check("one-off unavailable date also warns", oneOff.status === 201 && oneOff.body.warnings.some((w) => /unavailable/i.test(w)));

  // ---- 5. the screens, driven through the UI
  const d5 = localDate(5);
  const open3 = (await mkShift(d5, "14:00", "22:00")).body.shifts[0];
  await pageA.goto(`${BASE}/m`);
  await pageA.getByTestId("pick-up-card").getByText(/open shift.? you could take/).waitFor();
  await pageA.screenshot({ path: path.join(SHOTS, "ss-home.png"), fullPage: true });
  await pageA.getByTestId("pick-up-card").click();
  await pageA.getByRole("heading", { name: "Pick up shifts" }).waitFor();
  const card = pageA.getByTestId("open-shift").filter({ hasText: site.name }).first();
  await card.waitFor();
  await pageA.screenshot({ path: path.join(SHOTS, "ss-open-shifts.png"), fullPage: true });
  await card.getByRole("button", { name: "Take this shift" }).click();
  await pageA.getByText("Shift is yours").first().waitFor();
  check("taking a shift from the staff app screen works", (await prisma.shift.findUnique({ where: { id: open3.id } })).guardId === ava.id);
  await pageA.goto(`${BASE}/m/shifts`);
  await pageA.getByRole("button", { name: "Ask to swap" }).first().waitFor();
  await pageA.goto(`${BASE}/m/availability`);
  await pageA.getByTestId("avail-day-1").waitFor();
  await pageA.goto(`${BASE}/m/leave`);
  await pageA.getByRole("heading", { name: "Leave" }).waitFor();
  await pageA.fill("#lv-from", localDate(15));
  await pageA.fill("#lv-to", localDate(16));
  await pageA.getByRole("button", { name: "Request leave" }).click();
  await pageA.getByTestId("leave-row").first().waitFor();
  check("staff app screens render and leave can be requested from the form", (await prisma.leaveRequest.count({ where: { guardId: ava.id, status: "PENDING" } })) === 1);

  const adminPage = await admin.newPage();
  await adminPage.goto(`${BASE}/requests`);
  await adminPage.getByRole("heading", { name: "Requests" }).waitFor();
  await adminPage.getByRole("tab", { name: /Leave/ }).click();
  const leaveRow = adminPage.locator("li").filter({ hasText: ava.name }).first();
  await leaveRow.waitFor();
  await adminPage.screenshot({ path: path.join(SHOTS, "ss-requests.png"), fullPage: true });
  await leaveRow.getByRole("button", { name: /Approve/ }).click();
  await adminPage.getByRole("dialog").getByRole("button", { name: "Approve leave" }).click();
  await adminPage.getByText("Leave approved").first().waitFor();
  check("admin approves leave from the Requests page", (await prisma.leaveRequest.count({ where: { guardId: ava.id, status: "APPROVED" } })) === 1);
  await adminPage.goto(`${BASE}/guards/${ben.id}?tab=availability`);
  await adminPage.getByText("Availability", { exact: true }).first().waitFor();
  check("admin Requests page and employee availability render", true);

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
  const left = await prisma.guard.count({ where: { lastName: { startsWith: "E2E-SS-" } } });
  console.log(`cleanup: ${left === 0 ? "all test data removed" : `${left} test employees left behind`}`);
  await prisma.$disconnect();
}
const bad = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - bad}/${results.length} checks passed`);
process.exit(failed || bad ? 1 : 0);
