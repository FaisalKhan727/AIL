// End-to-end check of the employee record and HR against a running
// production build. Creates its own employee, manager and licence in the
// seeded co_auswide company (plus a throwaway second company for the
// cross-company check) and removes all of it at the end, restoring any HR
// settings it changed.
//
//   NEXTAUTH_URL=http://localhost:4200 npx next start -p 4200 > server.log 2>&1 &
//   SERVER_LOG=server.log BASE_URL=http://localhost:4200 node scripts/e2e-hr.mjs
//
// Needs Playwright (PLAYWRIGHT_DIR, default the global install) and the
// server's log, where mock SMS sign-in codes are printed.
import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";
import { PrismaClient } from "@prisma/client";

const require = createRequire(path.join(process.env.PLAYWRIGHT_DIR || "/opt/node-tools/node_modules", "noop.js"));
const { chromium } = require("playwright");

const BASE = process.env.BASE_URL || "http://localhost:4200";
const LOG = process.env.SERVER_LOG;
const SHOTS = process.env.SHOT_DIR || "/tmp";
const COMPANY = "co_auswide";
const ADMIN = { email: "info@auswidesecurityexperts.com.au", password: "Auswide@2016" };
const TAG = `E2E-HR-${Date.now().toString(36)}`;
const PHONE = "+61491570931";
const MGR_PHONE_SMS = "+61491570939";
const MANAGER = { email: `${TAG.toLowerCase()}@example.test`, password: `Mgr-${TAG}-pass`, name: `Manager ${TAG}` };
const SETTING_KEYS = ["hr_access", "hr_leave", "hr_reminder_phones", "compliance_reminders"];
if (!LOG) throw new Error("Set SERVER_LOG to the server's log file.");

const env = (() => { try { return fs.readFileSync(new URL("../.env", import.meta.url), "utf8"); } catch { return ""; } })();
const CRON_SECRET = process.env.CRON_SECRET || /^CRON_SECRET="?([^"\n]*)"?/m.exec(env)?.[1];

const prisma = new PrismaClient();
const results = [];
function check(name, ok, detail = "") {
  results.push({ name, ok });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  — ${detail}` : ""}`);
}
async function json(res) { try { return await res.json(); } catch { return null; } }
async function until(fn, ms = 10_000) { for (const t = Date.now(); Date.now() - t < ms;) { const v = await fn(); if (v) return v; await new Promise((r) => setTimeout(r, 200)); } return null; }
const ymd = (d) => d.toISOString().slice(0, 10);
const startedAt = new Date();

async function csrf(ctx) { return (await json(await ctx.request.get(`${BASE}/api/auth/csrf`))).csrfToken; }
async function signInAdmin(ctx, creds) {
  const r = await ctx.request.post(`${BASE}/api/auth/callback/credentials`, { form: { ...creds, csrfToken: await csrf(ctx), json: "true" } });
  const s = await json(await ctx.request.get(`${BASE}/api/auth/session`));
  if (!r.ok() || !s?.user || s.user.role === "GUARD") throw new Error(`admin sign-in failed for ${creds.email}`);
}
async function codeFor(phone, sinceBytes) {
  for (let i = 0; i < 50; i++) {
    const text = fs.readFileSync(LOG).subarray(sinceBytes).toString("utf8");
    const all = [...text.matchAll(new RegExp(`-> \\${phone}\\s+(\\d{6}) is your Vigilo sign-in code`, "g"))];
    if (all.length) return all[all.length - 1][1];
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`no sign-in code logged for ${phone}`);
}
async function drainJobs(timeoutMs = 15_000) {
  for (let t = Date.now(), nudged = false; Date.now() - t < timeoutMs;) {
    const pending = await prisma.job.count({ where: { companyId: COMPANY, status: { in: ["QUEUED", "RUNNING"] }, runAt: { lte: new Date() } } });
    if (!pending) return;
    if (!nudged && CRON_SECRET) { nudged = true; await fetch(`${BASE}/api/cron/jobs`, { method: "POST", headers: { authorization: `Bearer ${CRON_SECRET}` } }).catch(() => {}); }
    await new Promise((r) => setTimeout(r, 200));
  }
}

const PDF = Buffer.from("%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n");
// 1×1 PNG for the licence photo.
const PNG_DATAURL = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

const created = { guardId: null, managerId: null, otherCompanyId: null, settings: {} };

async function cleanup() {
  if (created.guardId) {
    await prisma.smsLog.deleteMany({ where: { guardId: created.guardId } });
    await prisma.mobileSession.deleteMany({ where: { guardId: created.guardId } });
    await prisma.deviceToken.deleteMany({ where: { guardId: created.guardId } });
    await prisma.enrollment.deleteMany({ where: { guardId: created.guardId } });
    await prisma.guard.deleteMany({ where: { id: created.guardId, companyId: COMPANY } }); // licences, HR rows cascade
  }
  await prisma.smsLog.deleteMany({ where: { toNumber: MGR_PHONE_SMS } }).catch(() => {});
  await prisma.guardOtp.deleteMany({ where: { phone: PHONE } }).catch(() => {});
  await prisma.job.deleteMany({ where: { companyId: COMPANY, OR: [{ dedupeKey: { startsWith: "hr-reminder:" } }, { createdAt: { gte: startedAt }, kind: "sms.send", payload: { path: ["guardId"], equals: created.guardId ?? "-" } }] } }).catch(() => {});
  if (created.managerId) {
    await prisma.mfaFactor.deleteMany({ where: { userId: created.managerId } });
    await prisma.adminUser.deleteMany({ where: { id: created.managerId, companyId: COMPANY } });
  }
  if (created.otherCompanyId) {
    await prisma.guard.deleteMany({ where: { companyId: created.otherCompanyId } });
    await prisma.auditEvent.deleteMany({ where: { companyId: created.otherCompanyId } });
    await prisma.company.deleteMany({ where: { id: created.otherCompanyId } });
  }
  for (const [key, value] of Object.entries(created.settings)) {
    if (value === null) await prisma.setting.deleteMany({ where: { companyId: COMPANY, key } });
    else await prisma.setting.upsert({ where: { companyId_key: { companyId: COMPANY, key } }, update: { value }, create: { companyId: COMPANY, key, value } });
  }
  // Test-only audit trail: events about the test employee and manager, and the HR settings changes made here.
  const ids = [created.guardId, created.managerId].filter(Boolean);
  await prisma.auditEvent.deleteMany({ where: { companyId: COMPANY, at: { gte: startedAt }, OR: [{ targetId: { in: ids } }, { actorId: { in: ids } }, { action: "hr.settings_updated" }, { action: "export.downloaded", meta: { path: ["export"], equals: "employees" } }] } });
}

async function main() {
  for (const key of SETTING_KEYS) {
    const row = await prisma.setting.findUnique({ where: { companyId_key: { companyId: COMPANY, key } } });
    created.settings[key] = row ? row.value : null;
  }
  const browser = await chromium.launch();
  const admin = await browser.newContext({ viewport: { width: 1360, height: 900 } });
  await signInAdmin(admin, ADMIN);
  const A = (p, init = {}) => admin.request.fetch(`${BASE}${p}`, { ...init, ...(init.body !== undefined ? { data: init.body } : {}) });

  // ---- setup: an employee (onboarding starts), a verified licence with a photo, a manager
  const g = await json(await A("/api/guards", { method: "POST", body: { firstName: "Hana", lastName: TAG, phone: PHONE, employmentType: "FULL_TIME" } }));
  if (!g?.id) throw new Error(`create guard failed: ${JSON.stringify(g)}`);
  created.guardId = g.id;
  const name = `Hana ${TAG}`;
  const lic = await json(await A("/api/licences", { method: "POST", body: { guardId: g.id, type: "SECURITY_1A", number: "123-456-78S", state: "VIC", issueDate: "2025-01-10", expiryDate: ymd(new Date(Date.now() + 400 * 86_400_000)), document: { name: "licence.png", dataUrl: PNG_DATAURL } } }));
  check("licence added with a photo", Boolean(lic?.id));
  const ver = await A(`/api/licences/${lic.id}/verify`, { method: "POST", body: { decision: "VERIFIED", method: "MANUAL", note: "Sighted original" } });
  check("licence verified manually", ver.status() === 200);
  const mgr = await json(await A("/api/admins", { method: "POST", body: { ...MANAGER, role: "MANAGER" } }));
  created.managerId = mgr?.id ?? null;
  check("test manager created", Boolean(created.managerId));
  const onb0 = await prisma.hrChecklistItem.count({ where: { guardId: g.id, kind: "ONBOARDING" } });
  check("onboarding checklist starts when the employee is added", onb0 >= 8, `${onb0} items`);

  // ---- 1. licence details and history on the record
  const page = await admin.newPage();
  await page.goto(`${BASE}/guards/${g.id}`);
  await page.getByRole("tab", { name: "Licences", exact: true }).click();
  const card = page.getByTestId("licence-card").first();
  await card.waitFor();
  const cardText = await card.innerText();
  check("licence tab shows type, number, state, dates and verification", /Unarmed Guard/.test(cardText) && cardText.includes("123-456-78S") && cardText.includes("VIC") && cardText.includes("10/01/2025") && /Verified by .+ · Manual check/.test(cardText) && cardText.includes("Sighted original"));
  check("VIC licence offers a register re-check", await card.getByRole("button", { name: /Re-check register/ }).isVisible());
  await card.getByRole("button", { name: "View", exact: true }).click();
  const img = card.locator("img");
  await img.waitFor();
  // Wait for the image to finish loading rather than sampling it the moment it appears.
  const loaded = await img.evaluate((el) => (el.complete && el.naturalWidth > 0) || new Promise((r) => { el.addEventListener("load", () => r(el.naturalWidth > 0)); el.addEventListener("error", () => r(false)); setTimeout(() => r(el.complete && el.naturalWidth > 0), 10_000); }));
  check("licence photo opens in the viewer", (await img.getAttribute("src")) === `/api/licences/${lic.id}/document` && loaded);
  await card.locator("summary").click();
  const hist = await card.locator("ol").innerText();
  check("licence history lists added, document and verified", /Added/.test(hist) && /Document attached/.test(hist) && /Verified/.test(hist));

  // ---- 2. HR employment details through the HR tab
  await page.getByRole("tab", { name: "HR", exact: true }).click();
  await page.getByLabel("Position / role title").fill("Senior security officer");
  await page.getByLabel("Start date", { exact: true }).fill("2026-02-02");
  await page.getByLabel("Standard hours per week").fill("38");
  await page.getByLabel("Award classification / level").fill("Level 3 per contract");
  await page.getByLabel("Reporting manager").selectOption(created.managerId);
  await page.getByRole("button", { name: "Save HR details" }).click();
  await page.getByText("HR details saved").first().waitFor();
  const prof = await prisma.employeeProfile.findUnique({ where: { guardId: g.id } });
  check("HR employment details saved", prof?.positionTitle === "Senior security officer" && ymd(prof.startDate) === "2026-02-02" && Number(prof.standardHours) === 38 && prof.reportingManagerId === created.managerId && prof.awardClassification === "Level 3 per contract");
  await page.getByTestId("paper-FWIS").getByRole("button", { name: "Today", exact: true }).click();
  await until(async () => (await prisma.employeeProfile.findUnique({ where: { guardId: g.id } }))?.paperwork?.FWIS);
  const fwisItem = await until(async () => (await prisma.hrChecklistItem.findFirst({ where: { guardId: g.id, key: "FWIS", completedAt: { not: null } } })));
  check("Fair Work Information Statement recorded and ticked on the onboarding checklist", Boolean(fwisItem));
  const licItem = await prisma.hrChecklistItem.findFirst({ where: { guardId: g.id, key: "LICENCE_VERIFIED" } });
  check("verified licence ticks its onboarding item", Boolean(licItem?.completedAt));

  // ---- 3. upload a contract that needs acknowledging
  await page.getByRole("tab", { name: "Documents", exact: true }).click();
  await page.getByRole("button", { name: "Upload", exact: true }).click();
  const dlg = page.getByRole("dialog");
  await dlg.getByLabel("File", { exact: true }).setInputFiles({ name: "contract.pdf", mimeType: "application/pdf", buffer: PDF });
  await dlg.getByLabel("Title", { exact: true }).fill(`Employment contract ${TAG}`);
  await dlg.getByLabel("Category").selectOption("CONTRACT");
  await dlg.getByLabel(/Share with the employee/).check();
  await dlg.getByLabel(/Ask them to acknowledge it/).check();
  await dlg.getByRole("button", { name: "Upload", exact: true }).click();
  await page.getByText("Document uploaded").first().waitFor();
  const doc = await prisma.employeeDocument.findFirst({ where: { guardId: g.id, category: "CONTRACT" } });
  check("contract uploaded, shared and awaiting acknowledgement", doc?.mime === "application/pdf" && doc.visibleToEmployee && doc.requiresAcknowledgement && !doc.acknowledgedAt);
  check("console shows it awaiting acknowledgement", (await page.getByTestId("ack-status").first().innerText()).includes("Awaiting"));
  const evil = await admin.request.post(`${BASE}/api/guards/${g.id}/documents`, { multipart: { file: { name: "evil.pdf", mimeType: "application/pdf", buffer: Buffer.from("<html><script>alert(1)</script></html>") }, category: "OTHER" } });
  check("a script disguised as a PDF is refused", evil.status() === 400);
  const fileRes = await A(`/api/hr/documents/${doc.id}/file`);
  check("HR admin opens the file (served as PDF, no-store)", fileRes.status() === 200 && fileRes.headers()["content-type"] === "application/pdf" && fileRes.headers()["cache-control"].includes("no-store"));

  // ---- 4. the employee acknowledges it in the staff app
  const staff = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const sp = await staff.newPage();
  await sp.goto(`${BASE}/m/login`);
  const since = fs.statSync(LOG).size;
  await sp.fill("#phone", PHONE.replace("+61", "0"));
  await sp.click("button[type=submit]");
  await sp.fill("#code", await codeFor(PHONE, since));
  await sp.click("button[type=submit]");
  await sp.waitForURL((u) => u.pathname === "/m", { timeout: 20_000 });
  await sp.goto(`${BASE}/m/profile`);
  const myLic = sp.getByTestId("my-licence").first();
  await myLic.waitFor();
  check("staff app profile shows their licence details", (await myLic.innerText()).includes("123-456-78S"));
  await sp.goto(`${BASE}/m/documents`);
  const myDoc = sp.getByTestId("my-document").filter({ hasText: TAG });
  await myDoc.waitFor();
  const docPage = await sp.request.get(`${BASE}/api/m/documents/${doc.id}/file`);
  check("employee can open the shared document", docPage.status() === 200);
  await myDoc.getByLabel(/Type your full name/).fill("Someone Else");
  await myDoc.getByRole("button", { name: "I acknowledge" }).click();
  await sp.getByText("Couldn't acknowledge").first().waitFor();
  await myDoc.getByLabel(/Type your full name/).fill(name);
  await myDoc.getByRole("button", { name: "I acknowledge" }).click();
  await myDoc.getByText(/Acknowledged by/).waitFor();
  await sp.screenshot({ path: path.join(SHOTS, "hr-staff-documents.png"), fullPage: true });
  const acked = await prisma.employeeDocument.findUnique({ where: { id: doc.id } });
  check("acknowledgement recorded with typed name and time", Boolean(acked.acknowledgedAt) && acked.acknowledgedName === name);
  const again = await sp.request.post(`${BASE}/api/m/documents/${doc.id}/acknowledge`, { data: { name } });
  check("a second acknowledgement is refused", again.status() === 409);
  await sp.goto(`${BASE}/m/emergency-contacts`);
  await sp.getByLabel("Name", { exact: true }).first().fill("Pat Lee");
  await sp.getByLabel("Relationship", { exact: true }).first().fill("Partner");
  await sp.getByLabel("Phone", { exact: true }).first().fill("0400 111 222");
  await sp.getByRole("button", { name: "Save", exact: true }).click();
  await sp.getByText("Saved").first().waitFor();
  check("employee edits their own emergency contacts", (await prisma.emergencyContact.count({ where: { guardId: g.id, name: "Pat Lee", phone: "0400 111 222" } })) === 1);

  // ---- 5. console sees the acknowledgement; onboarding progresses
  await page.reload();
  await page.getByRole("tab", { name: "Documents", exact: true }).click();
  const ackCell = page.getByTestId("ack-status").first();
  await ackCell.getByText("Acknowledged").waitFor();
  check("console shows who acknowledged and when", (await ackCell.innerText()).includes(name));
  await page.getByRole("tab", { name: "HR", exact: true }).click();
  const onb = page.getByTestId("checklist-ONBOARDING");
  await onb.waitFor();
  const before = await prisma.hrChecklistItem.count({ where: { guardId: g.id, kind: "ONBOARDING", completedAt: { not: null } } });
  check("acknowledged contract ticks 'contract signed'", Boolean(await prisma.hrChecklistItem.findFirst({ where: { guardId: g.id, key: "CONTRACT_SIGNED", completedAt: { not: null } } })));
  await onb.getByRole("checkbox", { name: "Uniform issued" }).click();
  const after = await until(async () => { const n = await prisma.hrChecklistItem.count({ where: { guardId: g.id, kind: "ONBOARDING", completedAt: { not: null } } }); return n > before ? n : null; });
  const uniform = await prisma.hrChecklistItem.findFirst({ where: { guardId: g.id, key: "UNIFORM_ISSUED" } });
  check("onboarding item ticked by an admin, with who", Boolean(after) && Boolean(uniform?.completedAt) && Boolean(uniform?.completedBy) && !uniform.completedBy.startsWith("System"), `${before} → ${after}`);

  // ---- 6. a warning note, visible to HR access only
  await page.getByRole("button", { name: "Add", exact: true }).first().click();
  await page.getByLabel("Type", { exact: true }).selectOption("WARNING");
  await page.getByLabel("Level", { exact: true }).selectOption("WRITTEN");
  await page.getByLabel("Title", { exact: true }).fill(`Late to post ${TAG}`);
  await page.getByLabel("Details", { exact: true }).fill("Arrived 40 minutes late without notice.");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await page.getByTestId("hr-notes").getByText(`Late to post ${TAG}`).waitFor();
  check("written warning recorded", (await prisma.hrNote.count({ where: { guardId: g.id, kind: "WARNING", level: "WRITTEN" } })) === 1);

  const manager = await browser.newContext({ viewport: { width: 1360, height: 900 } });
  await signInAdmin(manager, MANAGER);
  const M = (p) => manager.request.get(`${BASE}${p}`);
  const open = await json(await M(`/api/guards/${g.id}/notes`));
  check("a manager sees the warning while HR is open to managers", (open?.notes ?? []).some((n) => n.title === `Late to post ${TAG}`));
  await A("/api/hr/settings", { method: "PUT", body: { access: { restricted: true, adminIds: [] } } });
  // Admin records are cached for up to 30 s per server; HR access is read on every request.
  const refused = await M(`/api/guards/${g.id}/notes`);
  check("a manager without HR access is refused once HR is restricted", refused.status() === 403);
  check("…and can't open the employee's documents", (await M(`/api/hr/documents/${doc.id}/file`)).status() === 403);
  const mp = await manager.newPage();
  await mp.goto(`${BASE}/guards/${g.id}?tab=hr`);
  await mp.getByText(/HR records are restricted/).first().waitFor();
  check("restricted manager sees no HR or Documents tabs", (await mp.getByRole("tab", { name: "HR", exact: true }).count()) === 0 && (await mp.getByRole("tab", { name: "Documents", exact: true }).count()) === 0);
  check("…but still sees the licence tab", (await mp.getByRole("tab", { name: "Licences", exact: true }).count()) === 1);
  await A("/api/hr/settings", { method: "PUT", body: { access: { restricted: true, adminIds: [created.managerId] } } });
  check("selecting the manager gives HR access back", (await M(`/api/guards/${g.id}/notes`)).status() === 200);
  check("a manager can't change HR access", (await manager.request.put(`${BASE}/api/hr/settings`, { data: { access: { restricted: false, adminIds: [] } } })).status() === 403);

  // ---- 7. visa expiry reminder
  const visaExpiry = ymd(new Date(Date.now() + 10 * 86_400_000));
  await A(`/api/guards/${g.id}/hr`, { method: "PATCH", body: { rightToWork: "VISA", visaType: "Subclass 482", visaExpiry } });
  await A("/api/hr/settings", { method: "PUT", body: { reminderPhones: MGR_PHONE_SMS } });
  await prisma.setting.deleteMany({ where: { companyId: COMPANY, key: "compliance_reminders" } });
  const cron = await fetch(`${BASE}/api/cron/hr-reminders`, { headers: { authorization: `Bearer ${CRON_SECRET}` } });
  const cronBody = await cron.json().catch(() => null);
  check("reminder job runs", cron.status === 200 && cronBody?.due >= 1, JSON.stringify(cronBody));
  const jobKey = `hr-reminder:VISA:${g.id}:14`;
  const jobs = await prisma.job.findMany({ where: { dedupeKey: { startsWith: jobKey } } });
  check("visa reminder queued for the employee and the alert phone", jobs.some((j) => j.dedupeKey === `${jobKey}:employee`) && jobs.some((j) => j.dedupeKey === `${jobKey}:${MGR_PHONE_SMS}`));
  await drainJobs();
  const sms = await until(() => prisma.smsLog.findFirst({ where: { guardId: g.id, body: { contains: "visa" } } }));
  check("employee texted about the visa", Boolean(sms), sms?.body);
  const p2 = await prisma.employeeProfile.findUnique({ where: { guardId: g.id } });
  check("threshold recorded so it isn't sent twice", p2?.visaLastAlertDays === 14);
  const cron2 = await json(await fetch(`${BASE}/api/cron/hr-reminders`, { headers: { authorization: `Bearer ${CRON_SECRET}` } }));
  check("running again sends nothing new for it", (await prisma.job.count({ where: { dedupeKey: { startsWith: jobKey } } })) === jobs.length, JSON.stringify(cron2));
  const expiring = await json(await A("/api/hr/expiring"));
  check("visa surfaced on the Compliance page list", (expiring?.items ?? []).some((i) => i.kind === "VISA" && i.guardId === g.id));
  const ov = await json(await A("/api/overview"));
  const hrAction = (ov?.actions ?? []).find((a) => a.key === "hrdocs");
  check("dashboard action centre flags it", Boolean(hrAction), hrAction?.title);

  // ---- 8. leave balance
  await A("/api/hr/settings", { method: "PUT", body: { leave: { enabled: true, accrueFromHours: false, rates: { FULL_TIME: { annual: 4 / 52, personal: 2 / 52 }, PART_TIME: { annual: 4 / 52, personal: 2 / 52 } } } } });
  const lb = await json(await A(`/api/guards/${g.id}/leave-balances`, { method: "PUT", body: { ANNUAL: { hours: 40, asAt: "2026-11-01" }, PERSONAL: { hours: 15.2, asAt: "2026-11-01" } } }));
  check("leave balances computed", lb?.balances?.find((b) => b.type === "ANNUAL")?.balance === 40 && lb.balances.find((b) => b.type === "PERSONAL")?.balance === 15.2);
  await page.goto(`${BASE}/guards/${g.id}?tab=availability`);
  await page.getByText("Leave balances (estimate)").waitFor();
  check("leave balance shown on the record with the NES note", await page.getByText("40 h").first().isVisible() && await page.getByText(/payroll remains the source of truth/).first().isVisible());
  await sp.goto(`${BASE}/m/profile`);
  await sp.getByText("My leave balances").waitFor();
  check("employee sees their balance in the staff app", await sp.getByText("40 h").first().isVisible());

  // ---- 9. employee list: filters and export
  const list = await json(await A(`/api/hr/employees?q=${encodeURIComponent(TAG)}&documents=expiring`));
  const row = (list?.rows ?? [])[0];
  check("employee list filters by expiring documents", row?.id === g.id && row.documentsExpiring >= 1 && row.compliance.level !== "block");
  const csv = await A(`/api/hr/employees?q=${encodeURIComponent(TAG)}&format=csv`);
  const csvText = await csv.text();
  check("employee list exports as CSV", csv.headers()["content-type"].startsWith("text/csv") && csvText.includes(TAG) && csvText.includes("Licence expiry (soonest)"));
  await page.goto(`${BASE}/guards`);
  await page.getByPlaceholder(/Search name/).fill(TAG);
  await page.getByRole("link", { name }).first().waitFor();
  await page.screenshot({ path: path.join(SHOTS, "hr-employees.png") });
  const narrow = await admin.newPage();
  await narrow.setViewportSize({ width: 390, height: 844 });
  await narrow.goto(`${BASE}/guards/${g.id}?tab=hr`);
  await narrow.getByLabel("Position / role title").waitFor();
  const overflow = await narrow.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  await narrow.screenshot({ path: path.join(SHOTS, "hr-record-390.png"), fullPage: true });
  check("employee record fits a 390 px screen", overflow <= 1, `overflow ${overflow}px`);

  // ---- 10. audit trail
  const actions = (await prisma.auditEvent.findMany({ where: { companyId: COMPANY, targetId: g.id, at: { gte: startedAt } }, select: { action: true } })).map((e) => e.action);
  const want = ["hr.profile_updated", "hr.document_uploaded", "hr.document_viewed", "hr.document_acknowledged", "hr.checklist_item_updated", "hr.note_created", "hr.leave_balance_updated", "hr.emergency_contacts_updated", "hr.reminder_sent"];
  const missing = want.filter((a) => !actions.includes(a));
  check("HR reads and writes are in the audit log", missing.length === 0, missing.length ? `missing ${missing.join(", ")}` : `${actions.length} events`);
  await page.goto(`${BASE}/guards/${g.id}?tab=activity`);
  await page.getByText(/Opened "Employment contract/).first().waitFor();
  check("activity tab shows the audit trail for the person", true);

  // ---- 11. another company's document id
  const other = await prisma.company.create({ data: { name: `${TAG} Other`, slug: TAG.toLowerCase() } });
  created.otherCompanyId = other.id;
  const og = await prisma.guard.create({ data: { companyId: other.id, firstName: "Other", lastName: TAG, phone: "+61491570938" } });
  const od = await prisma.employeeDocument.create({ data: { companyId: other.id, guardId: og.id, category: "ID", title: "Other ID", fileName: "x.pdf", mime: "application/pdf", size: 9, uploadedBy: "seed", file: { create: { data: Buffer.from("%PDF-1.4\n") } } } });
  const xs = await Promise.all([A(`/api/hr/documents/${od.id}/file`), A(`/api/hr/documents/${od.id}`), A(`/api/hr/documents/${od.id}`, { method: "DELETE" }), A(`/api/guards/${og.id}/documents`), A(`/api/guards/${og.id}/notes`)]);
  check("another company's document and employee ids are refused (404)", xs.every((r) => r.status() === 404), xs.map((r) => r.status()).join(","));
  check("…and its document is untouched", (await prisma.employeeDocument.count({ where: { id: od.id } })) === 1);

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
  const left = await prisma.guard.count({ where: { lastName: TAG } }) + await prisma.adminUser.count({ where: { email: MANAGER.email } }) + await prisma.company.count({ where: { slug: TAG.toLowerCase() } });
  console.log(`cleanup: ${left === 0 ? "all test data removed" : `${left} test records left behind`}`);
  await prisma.$disconnect();
}
const bad = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - bad}/${results.length} checks passed`);
process.exit(failed || bad ? 1 : 0);
