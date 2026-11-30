// End-to-end check of the Live operations map and the security module switch
// against a running production build. Creates its own location, employee and
// shift in co_auswide and removes them at the end.
//
//   BASE_URL=http://localhost:3100 node --env-file=.env scripts/e2e-live-map.mjs
import { createRequire } from "node:module";
import path from "node:path";
import { PrismaClient } from "@prisma/client";

const require = createRequire(path.join(process.env.PLAYWRIGHT_DIR || "/opt/node-tools/node_modules", "noop.js"));
const { chromium } = require("playwright");
const BASE = process.env.BASE_URL || "http://localhost:3100";
const COMPANY = "co_auswide";
const ADMIN = { email: "info@auswidesecurityexperts.com.au", password: "Auswide@2016" };
const TAG = `E2E-MAP-${Date.now().toString(36)}`;
const SHOT = process.env.SHOT_DIR || "/tmp";
const prisma = new PrismaClient();
const results = [];
const check = (name, ok, detail = "") => { results.push({ ok }); console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  — ${detail}` : ""}`); };
const json = async (r) => { try { return await r.json(); } catch { return null; } };
const created = { siteId: null, guardId: null, rosterId: null, module: undefined };

async function cleanup() {
  if (created.rosterId) await prisma.roster.deleteMany({ where: { id: created.rosterId } });
  if (created.guardId) await prisma.guard.deleteMany({ where: { id: created.guardId } });
  if (created.siteId) await prisma.site.deleteMany({ where: { id: created.siteId } });
  if (created.module === null) await prisma.setting.deleteMany({ where: { companyId: COMPANY, key: "module_security" } });
  else if (created.module !== undefined) await prisma.setting.update({ where: { companyId_key: { companyId: COMPANY, key: "module_security" } }, data: { value: created.module } });
}

async function main() {
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 1100 } });
  const csrf = (await json(await ctx.request.get(`${BASE}/api/auth/csrf`))).csrfToken;
  await ctx.request.post(`${BASE}/api/auth/callback/credentials`, { form: { ...ADMIN, csrfToken: csrf, json: "true" } });
  const A = (p, init) => ctx.request.fetch(`${BASE}${p}`, init);
  created.module = (await prisma.setting.findUnique({ where: { companyId_key: { companyId: COMPANY, key: "module_security" } } }))?.value ?? null;

  // A location in Docklands with a guard clocked in 40 m away.
  const site = await json(await A("/api/sites", { method: "POST", data: { name: `${TAG} Docklands`, address: "1 Harbour Esplanade, Docklands VIC", latitude: -37.8183, longitude: 144.9468, geofenceM: 150 } }));
  created.siteId = site.id;
  check("location saved with coordinates", site.latitude === -37.8183 && site.geofenceM === 150);
  const g = await prisma.guard.create({ data: { companyId: COMPANY, firstName: "Mia", lastName: TAG, phone: "+61491570951" } });
  created.guardId = g.id;
  const roster = await prisma.roster.create({ data: { companyId: COMPANY, name: TAG, startDate: new Date(Date.now() - 86_400_000), endDate: new Date(Date.now() + 86_400_000) } });
  created.rosterId = roster.id;
  const now = Date.now();
  await prisma.shift.create({ data: { companyId: COMPANY, rosterId: roster.id, guardId: g.id, siteId: site.id, startAt: new Date(now - 3600_000), endAt: new Date(now + 4 * 3600_000), status: "CONFIRMED", confirmCode: TAG.slice(-8), clockInAt: new Date(now - 3500_000), clockInLat: -37.8186, clockInLng: 144.9472, clockInMethod: "GPS", clockInDistanceM: 40 } });

  const m = await json(await A("/api/live/map"));
  const ms = m.sites.find((s) => s.id === site.id);
  check("map data lists the location with coverage", ms && ms.rostered === 1 && ms.present === 1 && ms.radius === 150);
  check("map data places the guard at their clock-in", m.staff.some((s) => s.name === `Mia ${TAG}` && s.distanceM === 40 && s.method === "GPS"));

  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(`${BASE}/live`);
  await page.locator(".leaflet-container").waitFor({ timeout: 15_000 });
  await page.waitForTimeout(1500);
  const markers = await page.locator(".leaflet-interactive").count();
  check("map renders markers", markers >= 2, `${markers} interactive shapes`);
  await page.locator(".leaflet-interactive").last().click({ force: true }).catch(() => {});
  await page.screenshot({ path: path.join(SHOT, "live-map.png") });
  check("no page errors on Live", errors.length === 0, errors.join(" | "));

  // Security module off: hidden in the nav and refused by the API.
  const off = await A("/api/settings", { method: "PATCH", data: { module_security: "false" } });
  check("owner can switch security operations off", off.ok());
  check("alarms API refused when off", (await A("/api/alarms")).status() === 404);
  check("vehicles API refused when off", (await A("/api/vehicles")).status() === 404);
  check("patrol runs API refused when off", (await A("/api/patrol-runs")).status() === 404);
  check("incidents stay available", (await A("/api/incidents")).ok());
  await page.goto(`${BASE}/dashboard`);
  await page.locator("aside nav").waitFor();
  await page.waitForTimeout(800);
  const nav = await page.locator("aside nav").innerText();
  check("Alarm response, Patrols and Vehicles hidden from the sidebar", !/Alarm response|Patrols|Vehicles/.test(nav) && /Incidents/.test(nav));
  check("map data drops alarms and patrols when off", (await json(await A("/api/live/map"))).security === false);
  await A("/api/settings", { method: "PATCH", data: { module_security: "true" } });
  check("alarms API back when on", (await A("/api/alarms")).ok());
  await browser.close();
}

main()
  .catch((e) => { console.error(e); check("run completed", false, e.message); })
  .finally(async () => {
    await cleanup().then(() => console.log("cleanup: test data removed; setting restored")).catch((e) => console.error("cleanup failed", e));
    await prisma.$disconnect();
    const failed = results.filter((r) => !r.ok).length;
    console.log(`\n${results.length - failed}/${results.length} checks passed`);
    process.exit(failed ? 1 : 0);
  });
