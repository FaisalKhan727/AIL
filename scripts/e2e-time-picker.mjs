// Browser check of the time picker in the places people use it most: the
// shift form (date + start + finish, overnight), typing in loose formats,
// picking from the list, keyboard use, and the patrol window inside a page.
//
//   BASE_URL=http://localhost:3100 node --env-file=.env scripts/e2e-time-picker.mjs
import { createRequire } from "node:module";
import path from "node:path";
import { PrismaClient } from "@prisma/client";

const require = createRequire(path.join(process.env.PLAYWRIGHT_DIR || "/opt/node-tools/node_modules", "noop.js"));
const { chromium } = require("playwright");
const BASE = process.env.BASE_URL || "http://localhost:3100";
const SHOT = process.env.SHOT_DIR || "/tmp";
const ADMIN = { email: "info@auswidesecurityexperts.com.au", password: "Auswide@2016" };
const TAG = `E2E-TP-${Date.now().toString(36)}`;
const prisma = new PrismaClient();
const results = [];
const check = (name, ok, detail = "") => { results.push(ok); console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  — ${detail}` : ""}`); };
let rosterId = null;

async function main() {
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const csrf = (await (await ctx.request.get(`${BASE}/api/auth/csrf`)).json()).csrfToken;
  await ctx.request.post(`${BASE}/api/auth/callback/credentials`, { form: { ...ADMIN, csrfToken: csrf, json: "true" } });
  const d = new Date(Date.now() + 9 * 86_400_000).toISOString().slice(0, 10);
  const roster = await (await ctx.request.post(`${BASE}/api/rosters`, { data: { name: TAG, startDate: d, endDate: d } })).json();
  rosterId = roster.id;

  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(`${BASE}/rosters/${rosterId}`);
  await page.getByRole("button", { name: "Add shift" }).click();
  await page.locator("#shift-date").fill(d);

  // Type loose formats.
  const start = page.locator("#shift-start");
  await start.click();
  check("clicking opens the list of times", await page.getByRole("listbox").isVisible());
  await start.fill("10p");
  await page.keyboard.press("Enter");
  check("\"10p\" becomes 22:00", (await start.inputValue()) === "22:00");

  const end = page.locator("#shift-end");
  await end.click();
  const first = (await page.getByRole("listbox").getByRole("option").first().innerText()).replace(/\s+/g, " ");
  check("finish list starts after the start and shows the length", /^22:15 · 15 min/.test(first), first);
  await page.getByRole("listbox").getByRole("option", { name: /^02:00 · 4 h/ }).click();
  check("picking from the list sets the finish", (await end.inputValue()) === "02:00");
  const summary = await page.getByText(/4 h · finishes .* \(next day\)/).innerText().catch(() => "");
  check("overnight shift shows its length and next-day finish", Boolean(summary), summary);

  // Keyboard: arrows move by 15 minutes, Escape cancels, nonsense is rejected.
  await end.click();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  check("arrow down then Enter moves to the next time", (await end.inputValue()) === "02:15", await end.inputValue());
  await end.click(); await end.fill("2:00am"); await page.keyboard.press("Enter");
  await end.click(); await end.fill("banana"); await page.keyboard.press("Tab");
  check("text that isn't a time is rejected and the old time kept", (await end.inputValue()) === "02:00" && (await end.getAttribute("aria-invalid")) === "true");
  await end.click(); await end.fill("0130"); await page.keyboard.press("Escape");
  check("Escape keeps the previous time", (await end.inputValue()) === "02:00", await end.inputValue());
  check("Escape closes only the list, not the shift form", await page.locator("#shift-date").isVisible());
  await page.screenshot({ path: path.join(SHOT, "time-picker-shift.png") });

  // Save and confirm what reached the server.
  await page.locator("select").filter({ has: page.locator("option", { hasText: "Select site" }) }).selectOption({ index: 1 });
  await page.getByRole("button", { name: /^(Create|Save|Add shift)$/ }).last().click();
  await page.waitForTimeout(1500);
  const shift = await prisma.shift.findFirst({ where: { rosterId }, orderBy: { createdAt: "desc" } });
  const hours = shift ? (shift.endAt.getTime() - shift.startAt.getTime()) / 3_600_000 : null;
  check("saved shift runs overnight for 4 hours", hours === 4, `hours=${hours}`);

  // Phone width: the list is usable and doesn't overflow.
  const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, storageState: await ctx.storageState() });
  const p2 = await phone.newPage();
  await p2.goto(`${BASE}/patrols/new`);
  const ws = p2.locator("#ws");
  await ws.waitFor();
  await ws.click();
  const box = await p2.getByRole("listbox").boundingBox();
  check("patrol window list fits a phone screen", Boolean(box) && box.x >= 0 && box.x + box.width <= 390, JSON.stringify(box));
  await ws.fill("9pm"); await p2.keyboard.press("Enter");
  const we = p2.locator("#we");
  await we.click(); await we.fill("5a"); await p2.keyboard.press("Enter");
  check("patrol window typed as 9pm to 5a", (await ws.inputValue()) === "21:00" && (await we.inputValue()) === "05:00");
  await p2.screenshot({ path: path.join(SHOT, "time-picker-phone.png") });
  check("no page errors", errors.length === 0, errors.join(" | "));
  await browser.close();
}

main()
  .catch((e) => { console.error(e); check("run completed", false, e.message); })
  .finally(async () => {
    if (rosterId) { await prisma.shiftChange.deleteMany({ where: { rosterId } }); await prisma.roster.deleteMany({ where: { id: rosterId } }); }
    await prisma.$disconnect();
    const failed = results.filter((r) => !r).length;
    console.log(`\n${results.length - failed}/${results.length} checks passed`);
    process.exit(failed ? 1 : 0);
  });
