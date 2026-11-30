// End-to-end check of static guarding invoices, the invoice template and
// quotes against a running production build. Creates its own client, site,
// employee, roster and shifts in the seeded co_auswide company, and removes
// all of it (and restores the invoice settings it changed) at the end.
//
//   npx next build
//   PORT=3300 NEXTAUTH_URL=http://localhost:3300 npx next start -p 3300 &
//   BASE_URL=http://localhost:3300 node scripts/e2e-invoicing.mjs
//
// Needs Playwright (PLAYWRIGHT_DIR, default the global install).
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { fromZonedTime, toZonedTime } from "date-fns-tz";

const require = createRequire(path.join(process.env.PLAYWRIGHT_DIR || "/opt/node-tools/node_modules", "noop.js"));
const { chromium } = require("playwright");

const BASE = process.env.BASE_URL || "http://localhost:3300";
const SHOTS = process.env.SHOT_DIR || os.tmpdir();
const TZ = "Australia/Melbourne";
const COMPANY = "co_auswide";
const ADMIN = { email: "info@auswidesecurityexperts.com.au", password: "Auswide@2016" };
const TAG = `E2E-INV-${Date.now().toString(36)}`;
const SETTING_KEYS = [
  "invoice_settings", "invoice_logo", "invoice_next_number", "quote_next_number", "company_name", "company_legal_name", "company_abn", "company_address",
  "company_phone", "company_email", "payment_account_name", "payment_bsb", "payment_account_number", "payment_payid",
];
// A 1×1 PNG for the logo upload.
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");

const prisma = new PrismaClient();
const results = [];
function check(name, ok, detail = "") {
  results.push({ name, ok });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  — ${detail}` : ""}`);
}

const pad = (n) => String(n).padStart(2, "0");
const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const at = (day, hm) => fromZonedTime(`${day}T${hm}:00`, TZ);
function addDays(day, n) { const d = new Date(`${day}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }
async function json(res) { try { return await res.json(); } catch { return null; } }
async function csrf(ctx) { return (await json(await ctx.request.get(`${BASE}/api/auth/csrf`))).csrfToken; }

async function signInAdmin(ctx) {
  const r = await ctx.request.post(`${BASE}/api/auth/callback/credentials`, { form: { ...ADMIN, csrfToken: await csrf(ctx), json: "true" } });
  const s = await json(await ctx.request.get(`${BASE}/api/auth/session`));
  if (!r.ok() || !s?.user || s.user.role === "GUARD") throw new Error("admin sign-in failed");
}

const created = { clientIds: [], siteIds: [], guardId: null, rosterId: null, quoteTags: [TAG], settings: null };

async function cleanup() {
  const clientIds = [...created.clientIds, ...(await prisma.client.findMany({ where: { companyId: COMPANY, name: { startsWith: TAG } }, select: { id: true } })).map((c) => c.id)];
  await prisma.quote.deleteMany({ where: { companyId: COMPANY, OR: [{ prospectName: { startsWith: TAG } }, { clientId: { in: clientIds } }] } });
  const invoices = await prisma.invoice.findMany({ where: { companyId: COMPANY, clientId: { in: clientIds } }, select: { id: true } });
  await prisma.shift.updateMany({ where: { invoiceId: { in: invoices.map((i) => i.id) } }, data: { invoiceId: null } });
  await prisma.invoice.deleteMany({ where: { id: { in: invoices.map((i) => i.id) } } });
  if (created.rosterId) {
    const shiftIds = (await prisma.shift.findMany({ where: { rosterId: created.rosterId }, select: { id: true } })).map((s) => s.id);
    await prisma.shiftChange.deleteMany({ where: { OR: [{ rosterId: created.rosterId }, { shiftId: { in: shiftIds } }] } });
    await prisma.roster.deleteMany({ where: { id: created.rosterId, companyId: COMPANY } });
  }
  if (created.guardId) await prisma.guard.deleteMany({ where: { id: created.guardId, companyId: COMPANY } });
  const siteIds = [...created.siteIds, ...(await prisma.site.findMany({ where: { companyId: COMPANY, clientId: { in: clientIds } }, select: { id: true } })).map((s) => s.id)];
  await prisma.site.deleteMany({ where: { companyId: COMPANY, id: { in: siteIds } } });
  await prisma.client.deleteMany({ where: { companyId: COMPANY, id: { in: clientIds } } });
  if (created.settings) {
    for (const key of SETTING_KEYS) {
      const before = created.settings.get(key);
      if (before === undefined) await prisma.setting.deleteMany({ where: { companyId: COMPANY, key } });
      else await prisma.setting.upsert({ where: { companyId_key: { companyId: COMPANY, key } }, update: { value: before }, create: { companyId: COMPANY, key, value: before } });
    }
  }
}

async function main() {
  // Last week, Monday to Sunday (local), so every shift is in the past.
  const today = ymd(toZonedTime(new Date(), TZ));
  const back = (new Date(`${today}T12:00:00Z`).getUTCDay() + 6) % 7 + 7;
  const mon = addDays(today, -back);
  const sun = addDays(mon, 6);
  const wed = addDays(mon, 2), thu = addDays(mon, 3), sat = addDays(mon, 5);

  created.settings = new Map((await prisma.setting.findMany({ where: { companyId: COMPANY, key: { in: SETTING_KEYS } } })).map((s) => [s.key, s.value]));
  const client = await prisma.client.create({ data: { companyId: COMPANY, name: `${TAG} Client`, abn: "51824753556", billingEmail: "accounts@example.com", address: "2 Test Street\nMelbourne VIC 3000", paymentTermsDays: 14 } });
  created.clientIds.push(client.id);
  const site = await prisma.site.create({ data: { companyId: COMPANY, clientId: client.id, name: `${TAG} Dock`, address: "2 Test Street" } });
  created.siteIds.push(site.id);
  const guard = await prisma.guard.create({ data: { companyId: COMPANY, firstName: "Eve", lastName: `Tester${TAG.slice(-4)}`, phone: `+6149157${String(Date.now()).slice(-4)}` } });
  created.guardId = guard.id;
  const roster = await prisma.roster.create({ data: { companyId: COMPANY, name: TAG, startDate: new Date(`${mon}T00:00:00Z`), endDate: new Date(`${sun}T00:00:00Z`), status: "PUBLISHED" } });
  created.rosterId = roster.id;
  const mk = (day, s, e, endDay = day) => prisma.shift.create({ data: { rosterId: roster.id, companyId: COMPANY, guardId: guard.id, siteId: site.id, startAt: at(day, s), endAt: at(endDay, e), status: "CONFIRMED", confirmCode: randomBytes(6).toString("hex"), publishedAt: new Date() } });
  const shifts = [await mk(wed, "08:00", "16:00"), await mk(thu, "08:00", "16:00"), await mk(sat, "20:00", "04:00", addDays(sat, 1))];

  const browser = await chromium.launch();
  const admin = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  await signInAdmin(admin);
  const A = (p, init) => admin.request.fetch(`${BASE}${p}`, init);
  const page = await admin.newPage();
  const toast = (re) => page.getByText(re).first().waitFor({ timeout: 15_000 });

  // 1. Bill rates: base, Saturday and Sunday; no night rate (falls back).
  await page.goto(`${BASE}/invoicing/rates`);
  await page.getByLabel(`${site.name} Base rate`).fill("52.50");
  await page.getByLabel(`${site.name} Saturday rate`).fill("63");
  await page.getByLabel(`${site.name} Sunday rate`).fill("70");
  await page.getByRole("button", { name: /Save changes/ }).click();
  await toast("Bill rates saved");
  const rated = await prisma.site.findUnique({ where: { id: site.id } });
  check("bill rates saved per location", Number(rated.billRate) === 52.5 && Number(rated.billRateSat) === 63 && Number(rated.billRateSun) === 70 && rated.billRateNight === null);

  // 2. Approve the timesheets (the timesheets screen calls this endpoint).
  const appr = await json(await A(`/api/timesheets/approve`, { method: "POST", data: { ids: shifts.map((s) => s.id), includeFlagged: true } }));
  check("timesheets approved", appr?.approved === 3, JSON.stringify(appr));

  // 3. Template: company details, payment details, logo, wording, columns.
  await page.goto(`${BASE}/invoicing/template`);
  await page.locator("#p-legalName").fill(`${TAG} Security Pty Ltd`);
  await page.locator("#p-abn").fill("51 824 753 556");
  await page.locator("#p-address").fill("1 Supplier Road\nMelbourne VIC 3000");
  await page.locator("#p-accountName").fill("Auswide Security");
  await page.locator("#p-bsb").fill("063-000");
  await page.locator("#p-accountNumber").fill("12345678");
  await page.locator("#p-payId").fill("accounts@example.com");
  await page.locator("#t-header").fill(`Header ${TAG}`);
  await page.locator("#t-footer").fill(`Footer ${TAG}`);
  await page.locator("#t-terms").fill("Payment within 14 days by bank transfer.");
  await page.getByLabel("Accent colour hex").fill("#0f766e");
  await page.getByLabel("Guard", { exact: true }).uncheck();
  await page.locator("[data-testid=logo-input]").setInputFiles({ name: "logo.png", mimeType: "image/png", buffer: PNG });
  await toast("Logo ready");
  const preview = page.locator("[data-testid=template-preview]");
  check("live preview shows the edits before saving", (await preview.textContent()).includes(`Header ${TAG}`) && (await preview.locator("img").count()) === 1);
  await page.getByRole("button", { name: "Save template" }).click();
  await toast("Template saved");
  await page.screenshot({ path: path.join(SHOTS, "e2e-invoice-template.png"), fullPage: true });
  const saved = await json(await A(`/api/invoice-settings`));
  check("template saved", saved?.template?.headerText === `Header ${TAG}` && saved.template.columns.guard === false && saved.template.accent === "#0f766e" && saved.logo?.startsWith("data:image/png") && saved.profile.abn === "51824753556");
  const badLogo = await A(`/api/invoice-settings`, { method: "PUT", data: { logo: "data:image/svg+xml;base64,PHN2Zz4=" } });
  check("SVG logo refused", badLogo.status() === 400);

  // 4. Generate the static guarding invoice for last week (bulk dialog).
  await page.goto(`${BASE}/invoicing`);
  await page.getByRole("button", { name: "Generate for a period" }).click();
  await page.locator("#bulk-from").fill(mon);
  await page.locator("#bulk-to").fill(sun);
  const mine = page.getByLabel(`Invoice ${client.name}`);
  await mine.waitFor({ timeout: 15_000 });
  for (const box of await page.locator('[role=dialog] input[aria-label^="Invoice "]').all()) {
    if ((await box.getAttribute("aria-label")) !== `Invoice ${client.name}`) await box.uncheck();
  }
  await page.getByRole("button", { name: /^Create 1 draft$/ }).click();
  await toast(/1 draft invoice created/);
  let inv = await prisma.invoice.findFirst({ where: { companyId: COMPANY, clientId: client.id }, include: { lines: { orderBy: { position: "asc" } } } });
  const lineKey = (l) => `${l.serviceDate?.toISOString().slice(0, 10)}|${l.rateType}|${Number(l.quantity)}|${Number(l.unitPrice)}`;
  check("invoice has one line per shift and rate type", inv?.lines.length === 4 && JSON.stringify(inv.lines.map(lineKey)) === JSON.stringify([`${wed}|ORDINARY|8|52.5`, `${thu}|ORDINARY|8|52.5`, `${sat}|SATURDAY|4|63`, `${sat}|SUNDAY|4|70`]), inv?.lines.map(lineKey).join(", "));
  const locked = await prisma.shift.count({ where: { id: { in: shifts.map((s) => s.id) }, invoiceId: inv?.id } });
  check("timesheets locked to the invoice", locked === 3);
  const again = await json(await A(`/api/invoices/bulk?from=${mon}&to=${sun}`));
  check("billed hours are no longer billable", !again.clients.some((c) => c.clientId === client.id && c.shiftCount > 0));

  // 5. Issue it with an email to the client.
  await page.goto(`${BASE}/invoicing/${inv.id}`);
  await page.getByRole("button", { name: "Issue invoice" }).click();
  await toast(/INV-\d+ issued/);
  inv = await prisma.invoice.findUnique({ where: { id: inv.id }, include: { emails: true } });
  check("invoice issued with a due date from the client's terms", inv.status === "SENT" && inv.dueAt && Math.round((inv.dueAt - inv.issuedAt) / 86_400_000) === 14);
  check("email recorded (no provider configured)", inv.emails.length === 1 && inv.emails[0].toEmail === "accounts@example.com" && ["NOT_CONFIGURED", "SENT"].includes(inv.emails[0].status) && inv.emails[0].link?.endsWith(`/i/${inv.publicToken}`), inv.emails[0]?.status);
  await page.getByText("Not sent: no email provider").first().waitFor({ timeout: 10_000 }).then(() => check("email status shown on the invoice", true)).catch(() => check("email status shown on the invoice", false));
  const label = `INV-${String(inv.number).padStart(4, "0")}`;

  // 6. Printable A4 view uses the template.
  await page.goto(`${BASE}/print/invoices/${inv.id}`);
  const text = await page.locator("article").textContent();
  check("print view is a tax invoice with supplier and client ABNs", text.includes("Tax invoice") && text.includes(`${TAG} Security Pty Ltd`) && (text.match(/ABN 51 824 753 556/g) ?? []).length === 2);
  check("print view shows payment details and reference", text.includes("063-000") && text.includes("12345678") && text.includes("accounts@example.com") && (await page.locator("[data-testid=doc-payment]").textContent()).includes(label));
  check("print view shows header, footer and payment terms", text.includes(`Header ${TAG}`) && text.includes(`Footer ${TAG}`) && text.includes("Payment within 14 days by bank transfer."));
  const heads = await page.locator("article thead th").allTextContents();
  check("guard column hidden, date and site shown", !heads.includes("Guard") && heads.includes("Date") && heads.includes("Site"), heads.join(" | "));
  const descs = await page.locator("article tbody tr td:nth-child(4)").allTextContents();
  check("descriptions don't repeat the columns or name the guard", descs[0] === "Static guarding · Ordinary rate" && descs[2] === "Static guarding · Saturday rate" && !text.includes("Eve Tester"), descs.join(" | "));
  check("logo and accent colour applied", (await page.locator("article img").count()) === 1 && (await page.locator("article h1").evaluate((e) => getComputedStyle(e).color)) === "rgb(15, 118, 110)");
  check("GST and total inc GST", (await page.locator("[data-testid=doc-total]").textContent()) === "$1,509.20" && text.includes("GST (10%)$137.20"));
  await page.screenshot({ path: path.join(SHOTS, "e2e-invoice-print.png"), fullPage: true });
  // The global print stylesheet hides the console's chrome; the document's own
  // heading block (logo, supplier, title, number) must survive it.
  await page.emulateMedia({ media: "print" });
  const printed = {
    number: await page.locator("[data-testid=doc-number]").isVisible(),
    title: await page.locator("article h1").isVisible(),
    logo: await page.locator("article img").isVisible(),
    supplier: await page.locator("article").getByText(`${TAG} Security Pty Ltd`, { exact: true }).first().isVisible(),
  };
  check("printed invoice keeps the logo, supplier, title and number", Object.values(printed).every(Boolean), JSON.stringify(printed));
  await page.emulateMedia({ media: null });

  // 7. The client's link works without signing in.
  const anon = await browser.newContext();
  const ap = await anon.newPage();
  const pub = await ap.goto(`${BASE}/i/${inv.publicToken}`);
  check("client invoice link opens without a sign-in", pub.status() === 200 && (await ap.locator("[data-testid=doc-number]").textContent()) === label);
  check("unknown invoice token is a 404", (await ap.goto(`${BASE}/i/${"x".repeat(43)}`)).status() === 404);

  // 8. Voiding releases the timesheets; re-bill as a weekly summary.
  page.on("dialog", (d) => d.accept());
  await page.goto(`${BASE}/invoicing/${inv.id}`);
  await page.getByRole("button", { name: "Void" }).click();
  await toast(/voided/);
  check("void releases timesheets and the client link", (await prisma.shift.count({ where: { id: { in: shifts.map((s) => s.id) }, invoiceId: null } })) === 3 && (await prisma.invoice.findUnique({ where: { id: inv.id } })).publicToken === null);
  await A(`/api/clients/${client.id}`, { method: "PATCH", data: { invoiceDetail: "WEEKLY_SUMMARY" } });
  const bulk = await json(await A(`/api/invoices/bulk`, { method: "POST", data: { periodStart: mon, periodEnd: sun, clientIds: [client.id] } }));
  const sum = await prisma.invoice.findUnique({ where: { id: bulk.results[0]?.invoiceId ?? "-" }, include: { lines: { orderBy: { position: "asc" } } } });
  check("weekly summary: one line per site, rate type and week", sum?.lines.length === 3 && JSON.stringify(sum.lines.map(lineKey)) === JSON.stringify([`${mon}|ORDINARY|16|52.5`, `${mon}|SATURDAY|4|63`, `${mon}|SUNDAY|4|70`]) && sum.lines.every((l) => l.guardName === null), sum?.lines.map(lineKey).join(", "));

  // 9. Quote for a new client: create, send, accept via the public link, convert.
  await page.goto(`${BASE}/quotes`);
  await page.getByRole("button", { name: "New quote" }).click();
  await page.locator("#q-pn").fill(`${TAG} Prospect`);
  await page.locator("#q-pc").fill("Pat Buyer");
  await page.locator("#q-pe").fill("pat@example.com");
  await page.locator("#q-pad").fill("9 Prospect Lane");
  await page.locator("#q-site").fill(`${TAG} Warehouse`);
  await page.locator("#q-weekly").fill("40");
  await page.getByRole("button", { name: "Add static guard rate lines" }).click();
  const rates = ["54", "60", "66", "75", "120"]; // base, night, Saturday, Sunday, public holiday
  for (let i = 0; i < 5; i++) await page.getByLabel(`Line ${i + 1} rate`, { exact: true }).fill(rates[i]);
  await page.getByLabel("Line 1 quantity").fill("40");
  await page.getByRole("button", { name: "Save as draft" }).click();
  await page.waitForURL(/\/quotes\/[a-z0-9]+$/, { timeout: 15_000 });
  const quoteId = page.url().split("/").pop();
  let quote = await prisma.quote.findUnique({ where: { id: quoteId }, include: { lines: true } });
  check("quote saved as a draft with its lines", quote?.status === "DRAFT" && quote.lines.length === 5 && quote.prefix === "Q");
  const draftPage = await ap.goto(`${BASE}/q/${quote.publicToken}`);
  check("a draft quote isn't visible on its link", draftPage.status() === 404);
  await page.getByRole("button", { name: "Send quote" }).click();
  await toast(/Q-\d+ sent/);
  quote = await prisma.quote.findUnique({ where: { id: quoteId }, include: { emails: true } });
  check("quote sent and email recorded", quote.status === "SENT" && quote.emails.length === 1 && quote.emails[0].toEmail === "pat@example.com");
  const link = await page.locator("[data-testid=quote-link]").inputValue();
  check("quote link is unguessable", /\/q\/[A-Za-z0-9_-]{43}$/.test(link), link);

  await ap.goto(`${BASE}${new URL(link).pathname}`); // the link uses PUBLIC_BASE_URL
  const qtext = await ap.locator("article").textContent();
  check("client sees the quote with company branding", qtext.includes("Quotation") && qtext.includes(`Header ${TAG}`) && (await ap.locator("article img").count()) === 1);
  check("weekly estimate shown", qtext.includes("Estimated weekly cost for 40 guard-hours at $54.00/h"));
  await ap.locator("#qa-name").fill("Pat Buyer");
  await ap.locator("form input[type=checkbox]").check();
  await ap.locator("form button[type=submit]").click();
  await ap.locator("[data-testid=quote-answer-status]").waitFor({ timeout: 15_000 });
  await ap.screenshot({ path: path.join(SHOTS, "e2e-quote-accepted.png"), fullPage: true });
  quote = await prisma.quote.findUnique({ where: { id: quoteId } });
  check("client accepted: name, time and IP recorded", quote.status === "ACCEPTED" && quote.acceptedName === "Pat Buyer" && quote.acceptedAt && Boolean(quote.acceptedIp) && Boolean(quote.viewedAt));
  const twice = await anon.request.post(`${BASE}/api/q/${quote.publicToken}`, { data: { action: "decline", reason: "changed mind" } });
  check("an answered quote can't be answered again", twice.status() === 409);

  await page.reload();
  await page.locator("[data-testid=quote-history]").getByText("Accepted").waitFor({ timeout: 10_000 });
  check("acceptance shows in the console", (await page.locator("[data-testid=quote-history]").textContent()).includes("Pat Buyer"));
  await page.getByRole("button", { name: "Convert to client and rates" }).click();
  await page.locator("#cv-addr").fill("9 Prospect Lane");
  await page.getByRole("button", { name: "Convert", exact: true }).click();
  await toast("Quote converted");
  quote = await prisma.quote.findUnique({ where: { id: quoteId } });
  const newClient = quote.clientId ? await prisma.client.findUnique({ where: { id: quote.clientId } }) : null;
  const newSite = quote.convertedSiteId ? await prisma.site.findUnique({ where: { id: quote.convertedSiteId } }) : null;
  if (newClient) created.clientIds.push(newClient.id);
  if (newSite) created.siteIds.push(newSite.id);
  check("conversion created the client from the prospect", newClient?.name === `${TAG} Prospect` && newClient.billingEmail === "pat@example.com" && newClient.companyId === COMPANY);
  check("conversion set the location's bill rates", newSite?.clientId === newClient?.id && Number(newSite.billRate) === 54 && Number(newSite.billRateNight) === 60 && Number(newSite.billRateSat) === 66 && Number(newSite.billRateSun) === 75 && Number(newSite.billRatePh) === 120);
  const conv2 = await A(`/api/quotes/${quoteId}`, { method: "POST", data: { action: "convert" } });
  check("a quote converts only once", conv2.status() === 409);

  // 10. Decline and expiry on the public route.
  const mkQuote = async (name) => (await json(await A(`/api/quotes`, { method: "POST", data: { prospect: { name: `${TAG} ${name}`, email: "x@example.com" }, validUntil: addDays(today, 10), lines: [{ description: "Static guard, per hour", quantity: 1, unit: "hour", rate: 50, rateType: "ORDINARY" }] } }))).id;
  const q2 = await mkQuote("Decliner");
  await A(`/api/quotes/${q2}`, { method: "POST", data: { action: "send", email: false } });
  const t2 = (await prisma.quote.findUnique({ where: { id: q2 } })).publicToken;
  const dec = await anon.request.post(`${BASE}/api/q/${t2}`, { data: { action: "decline", reason: "Too expensive" } });
  const q2row = await prisma.quote.findUnique({ where: { id: q2 } });
  check("client can decline with a reason", dec.ok() && q2row.status === "DECLINED" && q2row.declineReason === "Too expensive");
  const q3 = await mkQuote("Expired");
  await A(`/api/quotes/${q3}`, { method: "POST", data: { action: "send", email: false } });
  await prisma.quote.update({ where: { id: q3 }, data: { validUntil: new Date(`${addDays(today, -1)}T00:00:00Z`) } });
  const t3 = (await prisma.quote.findUnique({ where: { id: q3 } })).publicToken;
  const exp = await anon.request.post(`${BASE}/api/q/${t3}`, { data: { action: "accept", name: "Late Person", agree: true } });
  const list = await json(await A(`/api/quotes`));
  check("an expired quote can't be accepted and reads as expired", exp.status() === 409 && list.find((q) => q.id === q3)?.displayStatus === "EXPIRED");

  // 11. Tenancy and rate limiting.
  const other = await prisma.invoice.findFirst({ where: { companyId: { not: COMPANY } }, select: { id: true } });
  if (other) check("another company's invoice is not found", (await A(`/api/invoices/${other.id}`)).status() === 404);
  const otherSite = await prisma.site.findFirst({ where: { companyId: { not: COMPANY } }, select: { id: true } });
  if (otherSite) check("can't set another company's bill rates", (await A(`/api/bill-rates`, { method: "PUT", data: { sites: [{ id: otherSite.id, billRate: 1 }] } })).status() === 400);
  let limited = false;
  for (let i = 0; i < 15 && !limited; i++) limited = (await anon.request.post(`${BASE}/api/q/${"z".repeat(43)}`, { data: { action: "decline", reason: "x" } })).status() === 429;
  check("public quote answers are rate limited", limited);

  await browser.close();
}

let failed = false;
try {
  await main();
} catch (e) {
  failed = true;
  console.error("ERROR", e);
} finally {
  await cleanup().catch((e) => console.error("cleanup failed", e));
  await prisma.$disconnect();
}
const bad = results.filter((r) => !r.ok);
console.log(`\n${results.length - bad.length}/${results.length} checks passed`);
process.exit(failed || bad.length ? 1 : 0);
