// End-to-end check of the platform features against a running production
// build: two-step sign-in (enrol, code, wrong code, rate limit, recovery
// code, require_mfa), the audit log (filters, CSV), API keys (scopes,
// revoke, tenancy, pagination) and webhooks (signed delivery, retry after a
// 500). Creates its own company, admins and data and removes all of it.
//
//   WEBHOOK_ALLOW_PRIVATE=true NEXTAUTH_URL=http://localhost:3800 npx next start -p 3800 > server.log 2>&1 &
//   BASE_URL=http://localhost:3800 node scripts/e2e-platform.mjs
//
// WEBHOOK_ALLOW_PRIVATE lets the production build post to the test's local
// receiver. Needs Playwright (PLAYWRIGHT_DIR, default the global install).
import { createRequire } from "node:module";
import { createHmac } from "node:crypto";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { PrismaClient } from "@prisma/client";
import bcrypt from "bcryptjs";

const require = createRequire(path.join(process.env.PLAYWRIGHT_DIR || "/opt/node-tools/node_modules", "noop.js"));
const { chromium } = require("playwright");

if (fs.existsSync(".env")) process.loadEnvFile(".env");
const BASE = process.env.BASE_URL || "http://localhost:3800";
const SHOTS = process.env.SHOT_DIR || "/tmp";
const CRON = process.env.CRON_SECRET;
const TAG = `e2e-plat-${Date.now().toString(36)}`;
const PASSWORD = "Platform-e2e-Passw0rd";
if (!CRON) throw new Error("CRON_SECRET must be set (in .env) for the webhook retry check.");

const prisma = new PrismaClient();
const results = [];
function check(name, ok, detail = "") {
  results.push({ name, ok: Boolean(ok) });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  — ${detail}` : ""}`);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function json(res) { try { return await res.json(); } catch { return null; } }

// ---- TOTP, computed independently of the app's code
const B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
function b32decode(s) {
  let bits = 0, value = 0; const out = [];
  for (const ch of s.replace(/[\s=]/g, "").toUpperCase()) { value = (value << 5) | B32.indexOf(ch); bits += 5; if (bits >= 8) { out.push((value >>> (bits - 8)) & 255); bits -= 8; } }
  return Buffer.from(out);
}
function totp(secret, ms = Date.now()) {
  const msg = Buffer.alloc(8); msg.writeBigUInt64BE(BigInt(Math.floor(ms / 30000)));
  const mac = createHmac("sha1", b32decode(secret)).update(msg).digest();
  const o = mac[mac.length - 1] & 15;
  return String((((mac[o] & 0x7f) << 24) | (mac[o + 1] << 16) | (mac[o + 2] << 8) | mac[o + 3]) % 1e6).padStart(6, "0");
}
// Each time step is accepted once per user, and only within ±1 step of now:
// use a later step each time, waiting for the clock when both are spent.
const lastStep = new Map();
async function freshCode(secret) {
  for (;;) {
    const now = Math.floor(Date.now() / 30000);
    const s = Math.max(now, (lastStep.get(secret) ?? -1) + 1);
    if (s <= now + 1) { lastStep.set(secret, s); return totp(secret, s * 30000 + 1000); }
    await sleep(1000);
  }
}

// ---- Sign-in helpers (NextAuth credentials callback with json=true)
async function csrf(ctx) { return (await json(await ctx.request.get(`${BASE}/api/auth/csrf`))).csrfToken; }
async function credentials(ctx, form) {
  const r = await ctx.request.post(`${BASE}/api/auth/callback/credentials`, { form: { ...form, csrfToken: await csrf(ctx), json: "true" }, maxRedirects: 0 });
  const body = await json(r);
  const url = body?.url ? new URL(body.url, BASE) : null;
  return { status: r.status(), error: url?.searchParams.get("error") ?? null };
}
async function session(ctx) { return json(await ctx.request.get(`${BASE}/api/auth/session`)); }
async function api(ctx, p, init = {}) {
  const r = await ctx.request.fetch(`${BASE}${p}`, { method: init.method || "GET", data: init.body, headers: init.headers });
  return { status: r.status(), body: await json(r), headers: r.headers(), raw: r };
}
async function bearer(key, p, init = {}) {
  const r = await fetch(`${BASE}${p}`, { method: init.method || "GET", headers: { authorization: `Bearer ${key}`, ...(init.body ? { "content-type": "application/json" } : {}) }, body: init.body ? JSON.stringify(init.body) : undefined });
  return { status: r.status, body: await json(r) };
}

// ---- Local webhook receiver: answers 500 to the first shift event, then 200.
const received = [];
let failNext = 1;
const receiver = http.createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    received.push({ headers: req.headers, body, at: Date.now() });
    const isShift = req.headers["vigilo-event"] === "shift.created";
    if (isShift && failNext > 0) { failNext--; res.writeHead(500).end("try later"); return; }
    res.writeHead(200).end("ok");
  });
});
function verify(secret, body, header) {
  const parts = Object.fromEntries(header.split(",").map((p) => p.split("=")));
  const want = createHmac("sha256", secret).update(`${parts.t}.${body}`).digest("hex");
  return parts.v1 === want && Math.abs(Date.now() / 1000 - Number(parts.t)) < 300;
}

let company;
async function setup() {
  company = await prisma.company.create({ data: { name: `E2E Platform ${TAG}`, slug: TAG } });
  const hash = await bcrypt.hash(PASSWORD, 10);
  const owner = await prisma.adminUser.create({ data: { email: `${TAG}-owner@example.test`, name: "E2E Owner", passwordHash: hash, role: "OWNER", companyId: company.id } });
  const manager = await prisma.adminUser.create({ data: { email: `${TAG}-mgr@example.test`, name: "E2E Manager", passwordHash: hash, role: "MANAGER", companyId: company.id } });
  const site = await prisma.site.create({ data: { companyId: company.id, name: "E2E Platform site", address: "1 Test St" } });
  const now = Date.now();
  const roster = await prisma.roster.create({ data: { companyId: company.id, name: "E2E platform roster", startDate: new Date(now - 86400000), endDate: new Date(now + 14 * 86400000) } });
  return { owner, manager, site, roster };
}

async function cleanup() {
  if (!company) return;
  const id = company.id;
  const admins = (await prisma.adminUser.findMany({ where: { companyId: id }, select: { id: true } })).map((a) => a.id);
  await prisma.webhookEndpoint.deleteMany({ where: { companyId: id } });
  await prisma.webhookDelivery.deleteMany({ where: { companyId: id } });
  await prisma.apiKey.deleteMany({ where: { companyId: id } });
  await prisma.mfaFactor.deleteMany({ where: { companyId: id } });
  await prisma.rateLimit.deleteMany({ where: { OR: [{ key: { contains: TAG } }, ...admins.map((a) => ({ key: { contains: a } }))] } });
  await prisma.shiftChange.deleteMany({ where: { companyId: id } });
  await prisma.shift.deleteMany({ where: { roster: { companyId: id } } });
  await prisma.roster.deleteMany({ where: { companyId: id } });
  await prisma.site.deleteMany({ where: { companyId: id } });
  await prisma.setting.deleteMany({ where: { companyId: id } });
  await prisma.auditEvent.deleteMany({ where: { companyId: id } });
  await prisma.adminUser.deleteMany({ where: { companyId: id } });
  await prisma.company.delete({ where: { id } });
}

async function main() {
  await new Promise((r) => receiver.listen(0, "127.0.0.1", r));
  const hookUrl = `http://127.0.0.1:${receiver.address().port}/hook`;
  const { owner, manager, site } = await setup();
  const browser = await chromium.launch();
  try {
    // ---------------- MFA enrolment
    const ownerCtx = await browser.newContext();
    let r = await credentials(ownerCtx, { email: owner.email, password: "not-the-password" });
    check("a wrong password is refused", r.error === "CredentialsSignin" && !(await session(ownerCtx))?.user);
    r = await credentials(ownerCtx, { email: owner.email, password: PASSWORD });
    const s0 = await session(ownerCtx);
    check("owner without MFA signs in with a password", s0?.user?.id === owner.id, `status ${r.status} ${r.error ?? ""}`);
    const start = await api(ownerCtx, "/api/account/mfa", { method: "POST", body: { action: "start" } });
    check("enrolment returns a secret and a QR code", start.status === 200 && /^[A-Z2-7]{32}$/.test(start.body?.secret) && start.body?.qr?.startsWith("data:image/png"));
    const secret = start.body.secret;
    const wrongConfirm = await api(ownerCtx, "/api/account/mfa", { method: "POST", body: { action: "confirm", code: "000000" } });
    check("enrolment refuses a wrong code", wrongConfirm.status === 400);
    const confirm = await api(ownerCtx, "/api/account/mfa", { method: "POST", body: { action: "confirm", code: await freshCode(secret) } });
    const recovery = confirm.body?.recoveryCodes ?? [];
    check("enrolment confirmed, 10 recovery codes shown once", confirm.status === 200 && recovery.length === 10);
    const status = await api(ownerCtx, "/api/account/mfa");
    check("status shows MFA on", status.body?.enabled === true && status.body?.recoveryCodesLeft === 10 && !("recoveryCodes" in status.body));

    // ---------------- Sign-in needs the code
    const c1 = await browser.newContext();
    r = await credentials(c1, { email: owner.email, password: PASSWORD });
    const ticket = r.error?.startsWith("MFA_REQUIRED:") ? r.error.slice(13) : null;
    check("password alone returns MFA_REQUIRED and no session", Boolean(ticket) && !(await session(c1))?.user);
    r = await credentials(c1, { mfaToken: ticket, code: "123456" });
    check("a wrong code is refused, still no session", r.error === "CredentialsSignin" && !(await session(c1))?.user, r.error);
    r = await credentials(c1, { mfaToken: ticket, code: await freshCode(secret) });
    const s1 = await session(c1);
    check("the right code issues the session", s1?.user?.id === owner.id, r.error ?? "");
    await c1.close();

    // Rate limit: five wrong codes lock out further tries, even a right one.
    const c2 = await browser.newContext();
    r = await credentials(c2, { email: owner.email, password: PASSWORD });
    const t2 = r.error.slice(13);
    for (let i = 0; i < 5; i++) await credentials(c2, { mfaToken: t2, code: String(100000 + i) });
    r = await credentials(c2, { mfaToken: t2, code: totp(secret, Date.now() + 30000) });
    check("wrong codes are rate limited (6th try refused even when right)", r.error === "MFA_RATE_LIMITED" && !(await session(c2))?.user, r.error);
    await prisma.rateLimit.deleteMany({ where: { key: `mfa:ADMIN:${owner.id}` } });
    await c2.close();

    // Recovery code: works once.
    const c3 = await browser.newContext();
    r = await credentials(c3, { email: owner.email, password: PASSWORD });
    r = await credentials(c3, { mfaToken: r.error.slice(13), code: recovery[0] });
    check("a recovery code signs in", (await session(c3))?.user?.id === owner.id, r.error ?? "");
    await c3.close();
    const c4 = await browser.newContext();
    r = await credentials(c4, { email: owner.email, password: PASSWORD });
    r = await credentials(c4, { mfaToken: r.error.slice(13), code: recovery[0] });
    check("the same recovery code is refused the second time", !(await session(c4))?.user && r.error === "CredentialsSignin", r.error);
    await c4.close();

    // The login page shows the second step.
    const page = await (await browser.newContext({ viewport: { width: 390, height: 844 } })).newPage();
    await page.goto(`${BASE}/login`);
    await page.fill("#email", owner.email);
    await page.fill("#password", PASSWORD);
    await page.click("button[type=submit]");
    await page.waitForSelector("#code", { timeout: 15000 });
    await page.screenshot({ path: `${SHOTS}/platform-login-code.png` });
    await page.fill("#code", await freshCode(secret));
    await page.click("button[type=submit]");
    await page.waitForURL(/\/dashboard/, { timeout: 20000 }).catch(() => {});
    check("login page asks for the code and signs in", /\/dashboard/.test(page.url()), page.url());
    await page.context().close();

    // ---------------- require_mfa
    r = await api(ownerCtx, "/api/settings", { method: "PATCH", body: { require_mfa: "true" } });
    check("owner turns on require_mfa", r.status === 200, JSON.stringify(r.body));
    const mgrCtx = await browser.newContext({ viewport: { width: 390, height: 844 } });
    await credentials(mgrCtx, { email: manager.email, password: PASSWORD });
    const blocked = await api(mgrCtx, "/api/guards");
    check("an admin without MFA is blocked from the API", blocked.status === 403 && blocked.body?.code === "mfa_enrolment_required");
    const mp = await mgrCtx.newPage();
    await mp.goto(`${BASE}/dashboard`);
    await mp.waitForURL(/\/mfa-setup/, { timeout: 15000 }).catch(() => {});
    check("…and sent to enrolment from the console", /\/mfa-setup/.test(mp.url()), mp.url());
    await mp.getByRole("button", { name: "Set up two-step sign-in" }).click();
    await mp.waitForSelector("[data-testid=mfa-secret]");
    await mp.screenshot({ path: `${SHOTS}/platform-mfa-setup.png`, fullPage: true });
    const mSecret = (await mp.textContent("[data-testid=mfa-secret]")).replace(/\s/g, "");
    await mp.fill("#mfa-confirm", totp(mSecret));
    await mp.getByRole("button", { name: "Turn on" }).click();
    await mp.waitForSelector("[data-testid=recovery-codes]");
    const after = await api(mgrCtx, "/api/guards");
    check("after enrolling, the console works", after.status === 200);
    const mgrAudit = await api(mgrCtx, "/api/audit");
    check("managers can't read the audit log", mgrAudit.status === 403);
    r = await api(ownerCtx, "/api/settings", { method: "PATCH", body: { require_mfa: "false" } });

    // ---------------- Audit log
    const logins = await api(ownerCtx, "/api/audit?action=admin.login&limit=200");
    const acts = new Set((logins.body?.events ?? []).map((e) => e.action));
    check("audit: action prefix filter returns sign-ins and failed sign-ins only", acts.has("admin.login") && acts.has("admin.login_failed") && [...acts].every((a) => a.startsWith("admin.login")), [...acts].join(","));
    const all = await api(ownerCtx, "/api/audit?limit=200");
    const allActs = new Set((all.body?.events ?? []).map((e) => e.action));
    check("audit: MFA enabled, wrong codes, recovery use and settings change recorded", ["admin.mfa_enabled", "admin.mfa_failed", "admin.mfa_recovery_used", "settings.updated"].every((a) => allActs.has(a)), [...allActs].join(","));
    const settingsEv = (all.body?.events ?? []).find((e) => e.action === "settings.updated");
    check("audit: settings change lists keys, not values", JSON.stringify(settingsEv?.meta) === JSON.stringify({ keys: ["require_mfa"] }));
    const byActor = await api(ownerCtx, `/api/audit?actor=${encodeURIComponent("E2E Manager")}`);
    check("audit: actor filter", (byActor.body?.events ?? []).length > 0 && byActor.body.events.every((e) => e.actorName === "E2E Manager"));
    const tomorrow = new Date(Date.now() + 2 * 86400000).toISOString().slice(0, 10);
    const future = await api(ownerCtx, `/api/audit?from=${tomorrow}`);
    check("audit: date range filter", future.status === 200 && future.body.events.length === 0);
    const p1 = await api(ownerCtx, "/api/audit?limit=2");
    const p2 = p1.body?.nextCursor ? await api(ownerCtx, `/api/audit?limit=2&cursor=${encodeURIComponent(p1.body.nextCursor)}`) : null;
    check("audit: cursor pagination", p2 && p2.body.events.length > 0 && p2.body.events[0].id !== p1.body.events[0].id && new Date(p2.body.events[0].at) <= new Date(p1.body.events[1].at));
    const csv = await ownerCtx.request.get(`${BASE}/api/audit/export?action=admin.`);
    const csvText = await csv.text();
    check("audit: CSV export", csv.status() === 200 && /text\/csv/.test(csv.headers()["content-type"]) && csvText.startsWith('"Time (UTC)"') && csvText.includes("admin.mfa_enabled"));
    const exp = await api(ownerCtx, "/api/audit?action=export.downloaded");
    check("audit: the export is itself audited", exp.body?.events?.some((e) => e.meta?.export === "audit_log"));

    // ---------------- API keys
    const ro = await api(ownerCtx, "/api/developers/keys", { method: "POST", body: { name: "Read only", scopes: ["shifts:read", "employees:read"] } });
    const roKey = ro.body?.key;
    check("API key created and shown once", ro.status === 201 && /^vg_live_[a-z0-9]{10}_[A-Za-z0-9]{40}$/.test(roKey ?? ""));
    const listed = await api(ownerCtx, "/api/developers/keys");
    check("…the list shows the prefix, never the key", JSON.stringify(listed.body).includes(ro.body.prefix) && !JSON.stringify(listed.body).includes(roKey));
    check("read scope reads", (await bearer(roKey, "/api/v1/employees")).status === 200);
    const denied = await bearer(roKey, "/api/v1/shifts", { method: "POST", body: { siteId: site.id, startAt: new Date().toISOString(), endAt: new Date(Date.now() + 3600000).toISOString() } });
    check("read scope can't write", denied.status === 403 && denied.body?.error?.code === "forbidden");
    check("a scope it wasn't given is refused", (await bearer(roKey, "/api/v1/invoices")).status === 403);
    const otherShift = await prisma.shift.findFirst({ where: { roster: { companyId: "co_auswide" } }, select: { id: true } });
    if (otherShift) check("another company's shift id is 404", (await bearer(roKey, `/api/v1/shifts/${otherShift.id}`)).status === 404);

    const rw = await api(ownerCtx, "/api/developers/keys", { method: "POST", body: { name: "Writer", scopes: ["shifts:write"] } });
    const rwKey = rw.body.key;

    // ---------------- Webhooks
    const ep = await api(ownerCtx, "/api/developers/webhooks", { method: "POST", body: { url: hookUrl, events: ["shift.created"] } });
    const hookSecret = ep.body?.secret;
    check("webhook endpoint created with a signing secret", ep.status === 201 && /^whsec_/.test(hookSecret ?? ""));
    const test = await api(ownerCtx, `/api/developers/webhooks/${ep.body.id}/test`, { method: "POST" });
    check("test send is delivered and signed", test.body?.ok === true && received.some((x) => x.headers["vigilo-event"] === "webhook.test" && verify(hookSecret, x.body, x.headers["vigilo-signature"])));

    const base = Date.now() + 2 * 86400000;
    const created = [];
    for (let i = 0; i < 3; i++) {
      const c = await bearer(rwKey, "/api/v1/shifts", { method: "POST", body: { siteId: site.id, startAt: new Date(base + i * 4 * 3600000).toISOString(), endAt: new Date(base + (i * 4 + 3) * 3600000).toISOString(), notes: TAG } });
      created.push(c);
    }
    check("write scope creates shifts", created.every((c) => c.status === 201 && c.body?.data?.object === "shift"));
    const pageA = await bearer(roKey, "/api/v1/shifts?limit=2");
    const pageB = pageA.body?.nextCursor ? await bearer(roKey, `/api/v1/shifts?limit=2&cursor=${pageA.body.nextCursor}`) : null;
    check("pagination: 2 + 1 with a cursor", pageA.body?.data?.length === 2 && pageB?.body?.data?.length === 1 && pageB.body.nextCursor === null);
    check("bad limit is a 400 in the error format", (await bearer(roKey, "/api/v1/shifts?limit=1000")).body?.error?.code === "invalid_request");

    // First attempt answered 500 (immediately after the create), then retried by the cron job.
    for (let i = 0; i < 50 && !received.some((x) => x.headers["vigilo-event"] === "shift.created"); i++) await sleep(100);
    const firstId = created[0].body.data.id;
    const del = await prisma.webhookDelivery.findFirst({ where: { endpointId: ep.body.id, event: "shift.created", payload: { path: ["data", "id"], equals: firstId } } });
    const attempt1 = received.find((x) => x.headers["vigilo-event"] === "shift.created" && JSON.parse(x.body).data.id === firstId);
    check("shift.created delivered with a valid signature", attempt1 && verify(hookSecret, attempt1.body, attempt1.headers["vigilo-signature"]));
    check("…the 500 leaves it pending for a retry", del?.status === "PENDING" && del.attempts === 1 && del.lastStatus === 500, `${del?.status} ${del?.attempts} ${del?.lastStatus}`);
    await prisma.webhookDelivery.update({ where: { id: del.id }, data: { nextAttemptAt: new Date() } });
    const cronBad = await fetch(`${BASE}/api/cron/webhooks`, { headers: { authorization: "Bearer wrong" } });
    check("cron endpoint needs CRON_SECRET", cronBad.status === 401);
    const cron = await fetch(`${BASE}/api/cron/webhooks`, { headers: { authorization: `Bearer ${CRON}` } });
    const after2 = await prisma.webhookDelivery.findUnique({ where: { id: del.id } });
    const attempts = received.filter((x) => x.headers["vigilo-event"] === "shift.created" && JSON.parse(x.body).data.id === firstId);
    check("cron retry delivers it (200)", cron.status === 200 && after2.status === "SUCCEEDED" && after2.attempts === 2 && attempts.length === 2);
    check("…with the same event id on both attempts", attempts.length === 2 && JSON.parse(attempts[0].body).id === JSON.parse(attempts[1].body).id);
    const deliveries = await api(ownerCtx, `/api/developers/webhooks/${ep.body.id}`);
    check("recent deliveries listed", (deliveries.body?.deliveries ?? []).length >= 4);

    // Revoke
    const rev = await api(ownerCtx, `/api/developers/keys/${ro.body.id}`, { method: "DELETE" });
    const gone = await bearer(roKey, "/api/v1/employees");
    check("revoked key gets 401", rev.status === 200 && gone.status === 401 && gone.body?.error?.code === "unauthorized");
    const keyAudit = await api(ownerCtx, "/api/audit?action=api_key.");
    check("audit: key created and revoked recorded", ["api_key.created", "api_key.revoked"].every((a) => keyAudit.body?.events?.some((e) => e.action === a)));
    const hookAudit = await api(ownerCtx, "/api/audit?action=webhook.");
    check("audit: webhook endpoint recorded", hookAudit.body?.events?.some((e) => e.action === "webhook.created"));

    // Developers and Audit log pages render.
    const op = await ownerCtx.newPage();
    await op.setViewportSize({ width: 390, height: 844 });
    await op.goto(`${BASE}/developers`);
    await op.getByText("vg_live_").first().waitFor({ timeout: 15000 });
    await op.screenshot({ path: `${SHOTS}/platform-developers.png`, fullPage: true });
    const overflow = await op.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
    check("Developers page renders at 390px without horizontal scroll", !overflow);
    await op.goto(`${BASE}/audit`);
    await op.getByText("signed in").first().waitFor({ timeout: 15000 }).catch(async (e) => { await op.screenshot({ path: `${SHOTS}/platform-audit-fail.png`, fullPage: true }); throw e; });
    await op.screenshot({ path: `${SHOTS}/platform-audit.png`, fullPage: true });
    check("Audit log page renders", true);
  } finally {
    await browser.close();
    receiver.close();
    await cleanup().catch((e) => console.error("cleanup failed", e));
    await prisma.$disconnect();
  }
  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} passed`);
  if (failed.length) process.exit(1);
}

main().catch(async (e) => {
  console.error(e);
  await cleanup().catch(() => {});
  process.exit(1);
});
