// End-to-end check of the Reports page (profitability and budgets) against a
// running production build. Creates its own client, two locations, an
// employee, a roster and shifts in the seeded co_auswide company, checks one
// client's figures against an independent calculation, sets and copies a
// budget, and removes everything it created at the end.
//
//   npx next build
//   PORT=3300 NEXTAUTH_URL=http://localhost:3300 npx next start -p 3300 &
//   BASE_URL=http://localhost:3300 node scripts/e2e-reports.mjs
//
// Needs Playwright (PLAYWRIGHT_DIR, default the global install).
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import fs from "node:fs";
import { randomBytes } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { fromZonedTime, toZonedTime } from "date-fns-tz";

const require = createRequire(path.join(process.env.PLAYWRIGHT_DIR || "/opt/node-tools/node_modules", "noop.js"));
const { chromium } = require("playwright");
const XLSX = createRequire(import.meta.url)("xlsx");

const BASE = process.env.BASE_URL || "http://localhost:3300";
const SHOTS = process.env.SHOT_DIR || os.tmpdir();
const TZ = "Australia/Melbourne";
const COMPANY = "co_auswide";
const ADMIN = { email: "info@auswidesecurityexperts.com.au", password: "Auswide@2016" };
const TAG = `E2E-RPT-${Date.now().toString(36)}`;

const prisma = new PrismaClient();
const results = [];
function check(name, ok, detail = "") {
  results.push({ name, ok: Boolean(ok) });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  — ${detail}` : ""}`);
}

const pad = (n) => String(n).padStart(2, "0");
const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const at = (day, hm) => fromZonedTime(`${day}T${hm}:00`, TZ);
function addDays(day, n) { const d = new Date(`${day}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }
const r2 = (n) => Math.round(n * 100) / 100;
const near = (a, b) => Math.abs(a - b) < 0.006;
async function json(res) { try { return await res.json(); } catch { return null; } }
async function csrf(ctx) { return (await json(await ctx.request.get(`${BASE}/api/auth/csrf`))).csrfToken; }
async function signInAdmin(ctx) {
  const r = await ctx.request.post(`${BASE}/api/auth/callback/credentials`, { form: { ...ADMIN, csrfToken: await csrf(ctx), json: "true" } });
  const s = await json(await ctx.request.get(`${BASE}/api/auth/session`));
  if (!r.ok() || !s?.user || s.user.role === "GUARD") throw new Error("admin sign-in failed");
}

const created = { clientId: null, siteIds: [], guardId: null, rosterId: null };

async function cleanup() {
  const scopeIds = [created.clientId, ...created.siteIds].filter(Boolean);
  if (scopeIds.length) await prisma.budget.deleteMany({ where: { companyId: COMPANY, scopeId: { in: scopeIds } } });
  if (created.rosterId) {
    const shiftIds = (await prisma.shift.findMany({ where: { rosterId: created.rosterId }, select: { id: true } })).map((s) => s.id);
    await prisma.shiftChange.deleteMany({ where: { OR: [{ rosterId: created.rosterId }, { shiftId: { in: shiftIds } }] } });
    await prisma.roster.deleteMany({ where: { id: created.rosterId, companyId: COMPANY } });
  }
  if (created.guardId) await prisma.guard.deleteMany({ where: { id: created.guardId, companyId: COMPANY } });
  if (created.siteIds.length) await prisma.site.deleteMany({ where: { companyId: COMPANY, id: { in: created.siteIds } } });
  if (created.clientId) await prisma.client.deleteMany({ where: { companyId: COMPANY, id: created.clientId } });
}

/** The approved pay rule version in force on a date (as lib/payroll-versions.ts picks it). */
async function rulesOn(day) {
  const v = await prisma.payRuleSet.findFirst({ where: { companyId: COMPANY, status: "APPROVED", effectiveFrom: { lte: new Date(`${day}T00:00:00Z`) } }, orderBy: { effectiveFrom: "desc" } });
  return v?.rules ?? {};
}
// Pay guide rounding: base × multiplier to the cent, half up.
const hourly = (base, mult) => Math.round(Math.round(base * mult * 1e6) / 1e4) / 100;

async function main() {
  const today = ymd(toZonedTime(new Date(), TZ));
  const back = (new Date(`${today}T12:00:00Z`).getUTCDay() + 6) % 7 + 7;
  const mon = addDays(today, -back), sun = addDays(mon, 6);
  const wed = addDays(mon, 2), thu = addDays(mon, 3), fri = addDays(mon, 4);
  const monthStart = `${today.slice(0, 7)}-01`;
  const holidays = await prisma.publicHoliday.count({ where: { companyId: COMPANY, date: { in: [wed, thu, fri, monthStart].map((d) => new Date(`${d}T00:00:00Z`)) } } });
  if (holidays) throw new Error("A public holiday falls on a test day; rerun next week.");

  const client = await prisma.client.create({ data: { companyId: COMPANY, name: `${TAG} Client` } });
  created.clientId = client.id;
  const rated = await prisma.site.create({ data: { companyId: COMPANY, clientId: client.id, name: `${TAG} Dock`, address: "1 Test St", billRate: 50, state: "VIC" } });
  const unrated = await prisma.site.create({ data: { companyId: COMPANY, clientId: client.id, name: `${TAG} Yard`, address: "2 Test St", state: "VIC" } });
  created.siteIds.push(rated.id, unrated.id);
  const guard = await prisma.guard.create({ data: { companyId: COMPANY, firstName: "Rita", lastName: `Report${TAG.slice(-4)}`, phone: `+6149158${String(Date.now()).slice(-4)}`, employmentType: "CASUAL", payRate: 30 } });
  created.guardId = guard.id;
  const roster = await prisma.roster.create({ data: { companyId: COMPANY, name: TAG, startDate: new Date(`${mon}T00:00:00Z`), endDate: new Date(`${sun}T00:00:00Z`), status: "PUBLISHED" } });
  created.rosterId = roster.id;
  const mk = (siteId, day, s, e, extra = {}) => prisma.shift.create({ data: { rosterId: roster.id, companyId: COMPANY, guardId: guard.id, siteId, startAt: at(day, s), endAt: at(day, e), status: "CONFIRMED", confirmCode: randomBytes(6).toString("hex"), publishedAt: new Date(), ...extra } });
  // A: rostered 08:00–15:00 but worked 08:00–16:00 with a 30 min break, approved → actual 7.5 h.
  const A = await mk(rated.id, wed, "08:00", "15:00", { workedStart: at(wed, "08:00"), workedEnd: at(wed, "16:00"), breakMins: 30 });
  // B: not approved → estimated at the rostered 8 h.
  const B = await mk(rated.id, thu, "08:00", "16:00");
  // C: at the location with no bill rate, approved.
  const C = await mk(unrated.id, fri, "08:00", "12:00", { workedStart: at(fri, "08:00"), workedEnd: at(fri, "12:00") });
  // D: this month (forecast for the monthly budget).
  await mk(rated.id, monthStart, "08:00", "16:00");
  // E: this week, so the overview has something to agree on.
  await mk(rated.id, addDays(mon, 9), "18:00", "23:00");

  const browser = await chromium.launch();
  const admin = await browser.newContext({ viewport: { width: 1440, height: 1000 }, acceptDownloads: true });
  await signInAdmin(admin);
  const A_ = (p, init) => admin.request.fetch(`${BASE}${p}`, init);
  const appr = await json(await A_(`/api/timesheets/approve`, { method: "POST", data: { ids: [A.id, C.id], includeFlagged: true } }));
  check("timesheets approved", appr?.approved === 2, JSON.stringify(appr));

  // Independent calculation for the client's rated location.
  const rules = await rulesOn(wed);
  const mult = rules.casual?.ORDINARY ?? 1.25, superRate = rules.superRate ?? 12, minEng = rules.minEngagementCasual ?? 4;
  const h = hourly(30, mult);
  const wagesOf = (hours) => r2(Math.max(hours, minEng) * h);
  const costOf = (hours) => { const w = wagesOf(hours); return r2(w + r2((w * superRate) / 100)); };
  const expected = {
    hours: 7.5 + 8 + 4,
    actualHours: 7.5 + 4,
    estimatedHours: 8,
    dockCost: r2(costOf(7.5) + costOf(8)),
    cost: r2(costOf(7.5) + costOf(8) + costOf(4)),
    revenue: r2(7.5 * 50 + 8 * 50),
  };
  expected.margin = r2(expected.revenue - expected.cost);

  // 1. API: the client's figures for last week.
  const rep = await json(await A_(`/api/reports/profitability?start=${mon}&end=${sun}`));
  const c = rep?.clients?.find((x) => x.id === client.id);
  check("client appears in the profitability report", !!c, rep?.error ?? "");
  check("hours: approved timesheets use worked times, others the roster", c && near(c.hours, expected.hours) && near(c.actualHours, expected.actualHours) && near(c.estimatedHours, expected.estimatedHours), c && `${c.hours}/${c.actualHours}/${c.estimatedHours}`);
  check("labour cost matches an independent award calculation incl. super", c && near(c.cost, expected.cost), c && `${c.cost} vs ${expected.cost}`);
  check("revenue at the location's bill rate; unrated location adds none", c && near(c.revenue, expected.revenue), c && `${c.revenue} vs ${expected.revenue}`);
  check("margin $ and %", c && near(c.margin, expected.margin) && near(c.marginPct, Math.round((expected.margin / expected.revenue) * 1000) / 10), c && `${c.margin} ${c.marginPct}%`);
  const dock = c?.sites.find((s) => s.id === rated.id);
  check("location row under the client", dock && near(dock.cost, expected.dockCost) && near(dock.revenue, expected.revenue));
  check("unrated location listed", rep?.unratedSites?.some((s) => s.id === unrated.id && near(s.hours, 4)));
  check("unbilled approved hours counted", c && near(c.unbilledApprovedHours, 11.5), c && String(c.unbilledApprovedHours));
  const emp = rep?.employees?.find((e) => e.id === guard.id);
  check("employee row", emp && near(emp.cost, expected.cost));
  const wk = rep?.weeks?.find((w) => w.id === mon);
  check("week bucket holds the shifts", rep?.weeks?.length === 1 && wk && wk.cost >= expected.cost);
  const bad = await A_(`/api/reports/profitability?start=${sun}&end=${mon}`);
  check("reversed range is refused", bad.status() === 400);

  // 2. Overview and Reports agree for this week.
  const [ov, thisWeek] = await Promise.all([json(await A_(`/api/overview`)), json(await A_(`/api/reports/profitability?preset=this_week`))]);
  check("overview labour cost and revenue match the Reports page", ov && thisWeek && ov.week.cost > 0 && near(ov.week.cost, thisWeek.summary.cost) && near(ov.week.revenue, thisWeek.summary.revenue), ov && thisWeek && `${ov.week.cost}/${thisWeek.summary.cost} ${ov.week.revenue}/${thisWeek.summary.revenue}`);

  // 3. UI: profitability tab.
  const page = await admin.newPage();
  const toast = (re) => page.getByText(re).first().waitFor({ timeout: 15_000 });
  await page.goto(`${BASE}/analytics`);
  await page.getByText("Incidents and alarms per day").first().waitFor({ timeout: 20_000 });
  check("operations tab still shows the operational stats", await page.getByText("Patrol completion by run").count() > 0);
  await page.getByRole("tab", { name: "Profitability" }).click();
  await page.waitForURL(/tab=profitability/);
  await page.getByLabel("Date range").selectOption("last_week");
  const table = page.locator("[data-testid=profit-clients]");
  const clientBtn = table.getByRole("button", { name: new RegExp(`${TAG} Client`) });
  await clientBtn.waitFor({ timeout: 20_000 });
  const rowText = await clientBtn.locator("xpath=ancestor::tr").innerText();
  const fmt = (n) => `$${n.toLocaleString("en-AU", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  check("client row shows cost and revenue", rowText.includes(fmt(expected.cost)) && rowText.includes(fmt(expected.revenue)), rowText.replace(/\s+/g, " "));
  await clientBtn.click();
  check("expanding the client shows linked locations", await table.getByRole("link", { name: `${TAG} Dock` }).getAttribute("href") === `/sites/${rated.id}`);
  check("unrated location noted with a link", await page.locator("[data-testid=profit-notes]").getByRole("link", { name: `${TAG} Yard` }).count() === 1);
  await page.screenshot({ path: path.join(SHOTS, "reports-profitability.png"), fullPage: true });
  const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "Export to Excel" }).click()]);
  const file = path.join(SHOTS, `${TAG}.xlsx`);
  await download.saveAs(file);
  const wb = XLSX.read(fs.readFileSync(file));
  const xc = XLSX.utils.sheet_to_json(wb.Sheets["By client"]).find((r) => r.Client === `${TAG} Client`);
  check("Excel export has the client's figures", xc && near(xc["Labour cost"], expected.cost) && near(xc.Revenue, expected.revenue), JSON.stringify(xc ?? {}));
  fs.rmSync(file, { force: true });
  await page.getByRole("tab", { name: "By employee" }).click();
  check("employee tab links to the employee", await page.getByRole("link", { name: `Rita Report${TAG.slice(-4)}` }).getAttribute("href") === `/guards/${guard.id}`);
  await page.getByRole("tab", { name: "Trend by week" }).click();
  check("trend chart renders", await page.getByRole("img", { name: "Revenue and labour cost by period" }).count() === 1);

  // 4. Budgets: set a monthly labour budget below the forecast.
  await page.getByRole("tab", { name: "Budgets" }).click();
  await page.waitForURL(/tab=budgets/);
  const input = page.getByLabel(`${TAG} Client labour budget`);
  await input.waitFor({ timeout: 20_000 });
  await input.fill("100");
  await input.press("Enter");
  await toast("Budget saved");
  const saved = await prisma.budget.findFirst({ where: { companyId: COMPANY, scope: "CLIENT", scopeId: client.id, period: "MONTH" } });
  check("budget stored for this month", saved && Number(saved.labourCost) === 100 && saved.periodStart.toISOString().slice(0, 10) === monthStart);
  const budgetRow = page.locator("tr", { has: page.getByLabel(`${TAG} Client labour budget`) });
  await budgetRow.getByText("Over").waitFor({ timeout: 15_000 });
  check("forecast over budget shows Over", true);
  const ov2 = await json(await A_(`/api/overview`));
  const alert = ov2?.actions?.find((a) => a.key === "budget");
  check("overview week figures unchanged when it also forecasts the month", ov2 && near(ov2.week.cost, thisWeek.summary.cost) && near(ov2.week.revenue, thisWeek.summary.revenue), ov2 && `${ov2.week.cost}`);
  check("action centre lists the client forecast over budget", alert && alert.detail.includes(`${TAG} Client`) && alert.href.includes("tab=budgets"), alert?.title);
  // Status thresholds through the API: hours budget a little above the forecast → at risk.
  const bRep = await json(await A_(`/api/budgets?period=MONTH&start=${monthStart}`));
  const dockLine = bRep.clients.find((x) => x.scopeId === client.id)?.sites.find((s) => s.scopeId === rated.id);
  await A_(`/api/budgets`, { method: "PUT", data: { scope: "SITE", scopeId: rated.id, period: "MONTH", periodStart: monthStart, hours: r2(dockLine.forecast.hours / 0.95) } });
  const bRep2 = await json(await A_(`/api/budgets?period=MONTH&start=${monthStart}`));
  const dock2 = bRep2.clients.find((x) => x.scopeId === client.id)?.sites.find((s) => s.scopeId === rated.id);
  check("hours budget just above the forecast is at risk", dock2?.status === "at_risk", `${dock2?.forecast.hours} of ${dock2?.budget.hours}: ${dock2?.status}`);
  const foreign = await A_(`/api/budgets`, { method: "PUT", data: { scope: "CLIENT", scopeId: "not-a-client", period: "MONTH", periodStart: monthStart, labourCost: 5 } });
  check("budget for another company's client is refused", foreign.status() === 404);
  const invalid = await A_(`/api/budgets`, { method: "PUT", data: { scope: "CLIENT", scopeId: client.id, period: "YEAR", periodStart: monthStart } });
  check("invalid period is refused", invalid.status() === 400);

  // 5. Same as last month: next month copies this month's budgets.
  await page.getByRole("button", { name: "Next period" }).click();
  await page.getByRole("button", { name: "Same as last month" }).click();
  await toast(/Copied \d+ budget/);
  const nextStart = addDays(`${monthStart.slice(0, 7)}-28`, 7).slice(0, 7) + "-01";
  const copied = await prisma.budget.findMany({ where: { companyId: COMPANY, scopeId: { in: [client.id, rated.id] }, periodStart: new Date(`${nextStart}T00:00:00Z`) } });
  check("budgets copied to next month", copied.length === 2 && copied.some((b) => Number(b.labourCost) === 100));
  await page.getByRole("button", { name: "Previous period" }).click();
  await page.screenshot({ path: path.join(SHOTS, "reports-budgets.png"), fullPage: true });

  // 6. Phone width: no sideways page scroll.
  const phone = await browser.newContext({ viewport: { width: 390, height: 844 } });
  await signInAdmin(phone);
  const p2 = await phone.newPage();
  for (const tab of ["profitability", "budgets"]) {
    await p2.goto(`${BASE}/analytics?tab=${tab}`);
    await p2.locator(tab === "budgets" ? "[data-testid=budget-table]" : "[data-testid=profit-summary]").waitFor({ timeout: 20_000 });
    const w = await p2.evaluate(() => document.documentElement.scrollWidth);
    check(`${tab} fits 390px without page scroll`, w <= 390, `scrollWidth ${w}`);
    await p2.screenshot({ path: path.join(SHOTS, `reports-${tab}-390.png`), fullPage: true });
  }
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
  const left = await prisma.client.count({ where: { companyId: COMPANY, name: { startsWith: TAG } } });
  check("test data removed", left === 0);
  await prisma.$disconnect();
  const bad = results.filter((r) => !r.ok);
  console.log(`\n${results.length - bad.length}/${results.length} checks passed`);
  if (failed || bad.length) process.exit(1);
}
