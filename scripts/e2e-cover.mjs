// End-to-end check of roster suggestions and the cover (replacement) flow
// against a running production build. Creates its own location (needing a
// crowd controller licence, which only its three employees hold), roster,
// shifts and employees in co_auswide, and removes all of it at the end.
//
//   BASE_URL=http://localhost:3100 SERVER_LOG=server.log node --env-file=.env scripts/e2e-cover.mjs
import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";
import { PrismaClient } from "@prisma/client";
import { fromZonedTime, toZonedTime } from "date-fns-tz";

const require = createRequire(path.join(process.env.PLAYWRIGHT_DIR || "/opt/node-tools/node_modules", "noop.js"));
const { chromium } = require("playwright");

const BASE = process.env.BASE_URL || "http://localhost:3100";
const LOG = process.env.SERVER_LOG;
const TZ = "Australia/Melbourne";
const COMPANY = "co_auswide";
const ADMIN = { email: "info@auswidesecurityexperts.com.au", password: "Auswide@2016" };
const TAG = `E2E-CV-${Date.now().toString(36)}`;
const PHONES = ["+61491570931", "+61491570932", "+61491570933"];
const MANAGER = "+61491570939";
const KEYS = ["cover_mode", "cover_offer_count", "attendance_alert_phones"];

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
if (!LOG) throw new Error("Set SERVER_LOG to the server's log file.");

const prisma = new PrismaClient();
const results = [];
const check = (name, ok, detail = "") => { results.push({ name, ok }); console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  — ${detail}` : ""}`); };
const pad = (n) => String(n).padStart(2, "0");
const localDate = (o) => { const z = toZonedTime(new Date(Date.now() + o * 86_400_000), TZ); return `${z.getFullYear()}-${pad(z.getMonth() + 1)}-${pad(z.getDate())}`; };
const at = (day, hm) => fromZonedTime(`${day}T${hm}:00`, TZ).toISOString();
const json = async (r) => { try { return await r.json(); } catch { return null; } };
const csrf = async (ctx) => (await json(await ctx.request.get(`${BASE}/api/auth/csrf`))).csrfToken;

async function codeFor(phone, since) {
  for (let i = 0; i < 50; i++) {
    const m = [...fs.readFileSync(LOG).subarray(since).toString("utf8").matchAll(new RegExp(`-> \\${phone}\\s+(\\d{6}) is your Vigilo sign-in code`, "g"))];
    if (m.length) return m[m.length - 1][1];
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`no sign-in code logged for ${phone}`);
}
async function signInGuard(ctx, phone) {
  const since = fs.statSync(LOG).size;
  await ctx.request.post(`${BASE}/api/m/otp`, { data: { phone } });
  const code = await codeFor(phone, since);
  await ctx.request.post(`${BASE}/api/auth/callback/guard-otp`, { form: { phone, code, csrfToken: await csrf(ctx), json: "true" } });
}

const created = { guards: [], siteId: null, rosterId: null, settings: new Map() };
async function cleanup() {
  const ids = created.rosterId ? (await prisma.shift.findMany({ where: { rosterId: created.rosterId }, select: { id: true } })).map((s) => s.id) : [];
  await prisma.shiftChange.deleteMany({ where: { OR: [{ rosterId: created.rosterId ?? "-" }, { shiftId: { in: ids } }] } });
  if (created.rosterId) await prisma.roster.deleteMany({ where: { id: created.rosterId, companyId: COMPANY } });
  if (created.guards.length) {
    await prisma.smsLog.deleteMany({ where: { guardId: { in: created.guards } } });
    await prisma.guard.deleteMany({ where: { id: { in: created.guards }, companyId: COMPANY } });
  }
  await prisma.smsLog.deleteMany({ where: { toNumber: MANAGER } }).catch(() => {});
  await prisma.guardOtp.deleteMany({ where: { phone: { in: PHONES } } }).catch(() => {});
  if (created.siteId) await prisma.site.deleteMany({ where: { id: created.siteId, companyId: COMPANY } });
  for (const [key, value] of created.settings) {
    if (value === null) await prisma.setting.deleteMany({ where: { companyId: COMPANY, key } });
    else await prisma.setting.update({ where: { companyId_key: { companyId: COMPANY, key } }, data: { value } });
  }
}

async function main() {
  const browser = await chromium.launch();
  const admin = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  await admin.request.post(`${BASE}/api/auth/callback/credentials`, { form: { ...ADMIN, csrfToken: await csrf(admin), json: "true" } });
  const A = (p, init) => admin.request.fetch(`${BASE}${p}`, init);
  const post = (p, data) => admin.request.post(`${BASE}${p}`, { data });

  for (const key of KEYS) created.settings.set(key, (await prisma.setting.findUnique({ where: { companyId_key: { companyId: COMPANY, key } } }))?.value ?? null);
  await A("/api/settings", { method: "PATCH", data: { cover_mode: "manual", attendance_alert_phones: MANAGER } });

  const site = await json(await post("/api/sites", { name: `${TAG} Stadium`, address: "Olympic Blvd, Melbourne VIC" }));
  created.siteId = site.id;
  await prisma.site.update({ where: { id: site.id }, data: { requiredLicences: ["SECURITY_2A"] } });
  const people = [];
  for (const [i, phone] of PHONES.entries()) {
    const first = ["Ava", "Ben", "Cleo"][i];
    const g = await json(await post("/api/guards", { firstName: first, lastName: TAG, phone }));
    created.guards.push(g.id);
    for (const type of ["SECURITY_1A", "SECURITY_2A"]) await prisma.licence.create({ data: { companyId: COMPANY, guardId: g.id, type, number: `${TAG}-${i}-${type}`, expiryDate: new Date("2030-01-01"), verification: "VERIFIED" } });
    people.push({ id: g.id, name: `${first} ${TAG}`, phone });
  }
  const [ava, ben, cleo] = people;
  const mine = new Set(created.guards);
  const d1 = localDate(10), d2 = localDate(11), d3 = localDate(12), d4 = localDate(13);
  // Ava can't work day 1.
  await prisma.availability.create({ data: { companyId: COMPANY, guardId: ava.id, kind: "UNAVAILABLE", date: new Date(`${d1}T00:00:00Z`) } });
  const roster = await json(await post("/api/rosters", { name: TAG, startDate: localDate(9), endDate: localDate(16) }));
  created.rosterId = roster.id;
  const mk = async (day, from, to, guardId = null) => (await json(await post("/api/shifts", { rosterId: roster.id, siteId: site.id, guardId, startAt: at(day, from), endAt: at(day, to) }))).shifts?.[0];

  // ---- suggestions
  const s1 = await mk(d1, "08:00", "16:00"), s2 = await mk(d1, "08:00", "16:00"), s3 = await mk(d1, "09:00", "17:00"), s4 = await mk(d2, "08:00", "16:00");
  const rec = await json(await post(`/api/rosters/${roster.id}/recommend`, {}));
  const byShift = Object.fromEntries(rec.suggestions.map((s) => [s.shiftId, s]));
  check("suggestions only use people holding the location's licence", rec.suggestions.every((s) => mine.has(s.guardId)), rec.suggestions.map((s) => s.name).join(", "));
  const day1 = [s1, s2, s3].map((s) => byShift[s.id]).filter(Boolean);
  check("overlapping shifts go to different people", new Set(day1.map((s) => s.guardId)).size === day1.length && day1.length === 2);
  check("no one is suggested on a day they're unavailable", day1.every((s) => s.guardId !== ava.id));
  const un = rec.unfilled.find((u) => [s1.id, s2.id, s3.id].includes(u.shiftId));
  check("the shift no one can work is explained", Boolean(un) && /already working|unavailable/.test(un.reason), un?.reason);
  check("each suggestion gives reasons", rec.suggestions.every((s) => s.reasons.length > 0));
  check("day 2 is suggested", Boolean(byShift[s4.id]));

  const apply = await json(await post(`/api/rosters/${roster.id}/recommend/apply`, { assignments: rec.suggestions.map((s) => ({ shiftId: s.shiftId, guardId: s.guardId })) }));
  check("applying assigns every suggestion", apply.applied === rec.suggestions.length, JSON.stringify(apply));
  const after = await prisma.shift.findMany({ where: { id: { in: rec.suggestions.map((s) => s.shiftId) } } });
  check("assigned, unpublished, pending", after.every((s) => s.guardId && s.publishedAt === null && s.status === "PENDING"));
  check("logged in history", (await prisma.shiftChange.count({ where: { shiftId: { in: after.map((s) => s.id) }, summary: { contains: "from a suggestion" } } })) === after.length);
  const again = await json(await post(`/api/rosters/${roster.id}/recommend/apply`, { assignments: rec.suggestions.slice(0, 1).map((s) => ({ shiftId: s.shiftId, guardId: s.guardId })) }));
  check("applying twice is refused", again.applied === 0 && /No longer open/.test(again.skipped[0]?.reason ?? ""));

  // A suggestion that has gone stale is checked again.
  const s5 = await mk(d3, "08:00", "16:00");
  await mk(d3, "10:00", "14:00", ben.id);
  const stale = await json(await post(`/api/rosters/${roster.id}/recommend/apply`, { assignments: [{ shiftId: s5.id, guardId: ben.id }] }));
  check("stale suggestion refused by the conflict check", stale.applied === 0 && /already rostered/.test(stale.skipped[0]?.reason ?? ""), stale.skipped[0]?.reason);

  // ---- release for cover and assign
  const d2shift = after.find((s) => s.id === s4.id);
  const was = d2shift.guardId;
  const rel = await A(`/api/shifts/${s4.id}/cover`, { method: "POST", data: { action: "release", reason: "Called in sick" } });
  const released = await prisma.shift.findUnique({ where: { id: s4.id } });
  check("release opens the shift and records why", rel.ok() && released.guardId === null && released.replacedGuardId === was && released.coverReason === "Called in sick");
  check("the released person can't be offered it back", (await prisma.shiftOffer.findFirst({ where: { shiftId: s4.id, guardId: was } }))?.status === "DECLINED");
  const cover = await json(await A("/api/cover"));
  const item = cover.shifts.find((c) => c.id === s4.id);
  check("cover list shows it with ranked replacements", Boolean(item) && item.ranked.length > 0 && item.reason === "Called in sick");
  check("ranked list excludes the person who dropped it", item.ranked.every((r) => r.guardId !== was && mine.has(r.guardId)));
  const pickId = item.ranked[0].guardId;
  const asg = await A(`/api/shifts/${s4.id}/cover`, { method: "POST", data: { action: "assign", guardId: pickId } });
  const covered = await prisma.shift.findUnique({ where: { id: s4.id } });
  check("assigning cover publishes it to the replacement", asg.ok() && covered.guardId === pickId && covered.publishedAt !== null);
  check("replacement is texted", (await prisma.smsLog.count({ where: { guardId: pickId, body: { contains: "you've been given a shift" } } })) === 1);

  // ---- employee declines in the app; automatic offer mode
  await A("/api/settings", { method: "PATCH", data: { cover_mode: "offer", cover_offer_count: "1" } });
  const s6 = await mk(d4, "08:00", "16:00", cleo.id);
  await prisma.shift.update({ where: { id: s6.id }, data: { publishedAt: new Date() } });
  const cctx = await browser.newContext();
  await signInGuard(cctx, cleo.phone);
  const dec = await cctx.request.post(`${BASE}/api/m/shifts/${s6.id}`, { data: { action: "decline", reason: "Sick" } });
  const s6a = await prisma.shift.findUnique({ where: { id: s6.id }, include: { offers: true } });
  check("declining in the app releases it in offer mode", dec.ok() && s6a.guardId === null && s6a.replacedGuardId === cleo.id && /Sick/.test(s6a.coverReason ?? ""));
  const offered = s6a.offers.filter((o) => o.status === "OFFERED");
  check("offered to the best one replacement only", offered.length === 1 && offered[0].guardId !== cleo.id && mine.has(offered[0].guardId));
  await drainJobs();
  check("replacement texted the offer", (await prisma.smsLog.count({ where: { guardId: offered[0]?.guardId, body: { startsWith: `Open shift: ${site.name}` } } })) >= 1);
  const mgr = await prisma.smsLog.findFirst({ where: { toNumber: MANAGER, body: { contains: "declined" } }, orderBy: { receivedAt: "desc" } });
  check("manager told who declined and who was offered it", Boolean(mgr) && mgr.body.includes("Cleo") && mgr.body.includes("Offered to"), mgr?.body);
  const pending = (await json(await A("/api/dashboard"))).kpis.requestsPending;
  check("cover needed counts towards Requests", pending >= 1);

  // ---- manual mode: declined shift stays listed until someone acts
  await A("/api/settings", { method: "PATCH", data: { cover_mode: "manual" } });
  const s7 = await mk(d4, "18:00", "23:00", ava.id);
  await prisma.shift.update({ where: { id: s7.id }, data: { publishedAt: new Date() } });
  const actx = await browser.newContext();
  await signInGuard(actx, ava.phone);
  await actx.request.post(`${BASE}/api/m/shifts/${s7.id}`, { data: { action: "decline", reason: "Clash" } });
  const s7a = await prisma.shift.findUnique({ where: { id: s7.id } });
  const list2 = await json(await A("/api/cover"));
  check("in manual mode a declined shift stays assigned and is listed", s7a.guardId === ava.id && s7a.status === "REJECTED" && list2.shifts.some((c) => c.id === s7.id && c.state === "DECLINED"));
  const off2 = await json(await A(`/api/shifts/${s7.id}/cover`, { method: "POST", data: { action: "offer", count: 2 } }));
  check("offer to top 2 from the list", off2.offeredTo?.length >= 1 && !off2.offeredTo.some((n) => n.startsWith("Ava")), JSON.stringify(off2));

  // ---- UI
  const page = await admin.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await mk(d3, "18:00", "23:00");
  await page.goto(`${BASE}/rosters/${roster.id}`);
  await page.getByRole("button", { name: "Suggest staff" }).click();
  await page.getByText("Suggested staff for open shifts").waitFor();
  await page.getByRole("button", { name: /^Assign \d+ shift/ }).waitFor();
  check("schedule shows the suggestion review", await page.locator("select[aria-label=Employee]").count() >= 1);
  await page.screenshot({ path: path.join(path.dirname(LOG), "suggest.png") });
  await page.keyboard.press("Escape");
  await page.goto(`${BASE}/requests`);
  await page.getByRole("tab", { name: /Cover needed/ }).or(page.getByRole("button", { name: /Cover needed/ })).first().click();
  await page.getByText("Ranked", { exact: false }).or(page.getByRole("button", { name: /^Assign$/ })).first().waitFor({ timeout: 10_000 }).catch(() => {});
  check("Requests lists shifts needing cover", (await page.getByText(`${TAG} Stadium`).count()) >= 1);
  await page.screenshot({ path: path.join(path.dirname(LOG), "cover.png") });
  check("no page errors", errors.length === 0, errors.join(" | "));
  await browser.close();
}

main()
  .catch((e) => { console.error(e); check("run completed", false, e.message); })
  .finally(async () => {
    await cleanup().then(() => console.log("cleanup: all test data removed; settings restored")).catch((e) => console.error("cleanup failed", e));
    await prisma.$disconnect();
    const failed = results.filter((r) => !r.ok).length;
    console.log(`\n${results.length - failed}/${results.length} checks passed`);
    process.exit(failed ? 1 : 0);
  });
