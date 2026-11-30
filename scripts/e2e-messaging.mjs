// End-to-end check of messaging, push registration and native-app bearer
// auth against a running production build. Creates its own site, roster,
// guards and a second company, and removes all of it at the end.
//
//   NEXTAUTH_URL=http://localhost:3600 npx next start -p 3600 > server.log 2>&1 &
//   BASE_URL=http://localhost:3600 SERVER_LOG=server.log node scripts/e2e-messaging.mjs
//
// Needs Playwright (PLAYWRIGHT_DIR, default the global install) and the
// server's log, where mock SMS sign-in codes and mock pushes are printed.
import { createRequire } from "node:module";
import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { PrismaClient } from "@prisma/client";

const require = createRequire(path.join(process.env.PLAYWRIGHT_DIR || "/opt/node-tools/node_modules", "noop.js"));
const { chromium } = require("playwright");

const BASE = process.env.BASE_URL || "http://localhost:3600";
const LOG = process.env.SERVER_LOG;
const SHOTS = process.env.SHOT_DIR || "/tmp";
const COMPANY = "co_auswide";
const ADMIN = { email: "info@auswidesecurityexperts.com.au", password: "Auswide@2016" };
const TAG = `E2E-MSG-${Date.now().toString(36)}`;
// Random numbers in a test range, so parallel runs (and other suites) never collide.
const BASE_NO = 100 + Math.floor(Math.random() * 890);
const PHONES = [0, 1, 2, 3].map((i) => `+6149157${String(BASE_NO + i).padStart(4, "0")}`);
if (!LOG) throw new Error("Set SERVER_LOG to the server's log file.");

const prisma = new PrismaClient();
const results = [];
function check(name, ok, detail = "") {
  results.push({ name, ok: Boolean(ok) });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  — ${detail}` : ""}`);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function json(res) { try { return await res.json(); } catch { return null; } }
const status = (r) => (typeof r.status === "function" ? r.status() : r.status);

async function csrf(ctx) { return (await json(await ctx.request.get(`${BASE}/api/auth/csrf`))).csrfToken; }
async function signInAdmin(ctx) {
  await ctx.request.post(`${BASE}/api/auth/callback/credentials`, { form: { ...ADMIN, csrfToken: await csrf(ctx), json: "true" } });
  const s = await json(await ctx.request.get(`${BASE}/api/auth/session`));
  if (!s?.user || s.user.role === "GUARD") throw new Error("admin sign-in failed");
  return s.user;
}
async function codeFor(phone, sinceBytes) {
  for (let i = 0; i < 50; i++) {
    const text = fs.readFileSync(LOG).subarray(sinceBytes).toString("utf8");
    const all = [...text.matchAll(new RegExp(`-> \\${phone}\\s+(\\d{6}) is your Vigilo sign-in code`, "g"))];
    if (all.length) return all[all.length - 1][1];
    await sleep(200);
  }
  throw new Error(`no sign-in code logged for ${phone}`);
}
async function signInGuardCookie(ctx, phone) {
  const since = fs.statSync(LOG).size;
  const r = await ctx.request.post(`${BASE}/api/m/otp`, { data: { phone } });
  if (!r.ok()) throw new Error(`otp request failed: ${r.status()}`);
  const code = await codeFor(phone, since);
  await ctx.request.post(`${BASE}/api/auth/callback/guard-otp`, { form: { phone, code, csrfToken: await csrf(ctx), json: "true" } });
  const s = await json(await ctx.request.get(`${BASE}/api/auth/session`));
  if (s?.user?.role !== "GUARD") throw new Error(`guard sign-in failed for ${phone}`);
}

/** A bearer client: fetch with the token, JSON in and out. */
function bearer(token) {
  return async (p, init = {}) => {
    const headers = { authorization: `Bearer ${token}`, ...(init.body && !(init.body instanceof FormData) ? { "content-type": "application/json" } : {}), ...(init.headers || {}) };
    const res = await fetch(`${BASE}${p}`, { ...init, headers, body: init.body && !(init.body instanceof FormData) && typeof init.body !== "string" ? JSON.stringify(init.body) : init.body });
    return { status: res.status, body: await json(res), headers: res.headers };
  };
}
/** Cookie client (Playwright request context). */
function cookie(ctx) {
  return async (p, init = {}) => {
    const res = await ctx.request.fetch(`${BASE}${p}`, { method: init.method || "GET", data: init.body, multipart: init.multipart, headers: init.headers });
    return { status: res.status(), body: await json(res), headers: res.headers(), raw: res };
  };
}
/** A session row made directly (for guards that don't need the OTP flow). */
async function directToken(companyId, guardId) {
  const token = `vgm_${randomBytes(32).toString("base64url")}`;
  const s = await prisma.mobileSession.create({ data: { companyId, guardId, tokenHash: createHash("sha256").update(token).digest("hex"), platform: "ANDROID", expiresAt: new Date(Date.now() + 86_400_000) } });
  return { token, sessionId: s.id };
}
const cid = () => `e2e-${randomBytes(9).toString("hex")}`;
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");

const created = { guards: [], siteId: null, rosterId: null, companyB: null, setting: undefined, convIds: new Set() };

async function cleanup() {
  const guardIds = created.guards;
  await prisma.conversation.deleteMany({ where: { OR: [{ id: { in: [...created.convIds] } }, { siteId: created.siteId ?? "-" }, ...(created.companyB ? [{ companyId: created.companyB }] : [])] } });
  // Any conversation one of the test guards ended up in (e.g. created from the UI).
  const leftovers = await prisma.conversationMember.findMany({ where: { guardId: { in: guardIds } }, select: { conversationId: true } });
  await prisma.conversation.deleteMany({ where: { id: { in: leftovers.map((l) => l.conversationId) }, kind: { in: ["DIRECT", "GROUP"] } } });
  await prisma.conversationMember.deleteMany({ where: { guardId: { in: guardIds } } });
  await prisma.messageAttachment.deleteMany({ where: { uploaderKey: { in: guardIds.map((g) => `g:${g}`) } } });
  await prisma.deviceToken.deleteMany({ where: { guardId: { in: guardIds } } });
  await prisma.deviceToken.deleteMany({ where: { token: { startsWith: "e2e-fcm-" } } });
  await prisma.mobileSession.deleteMany({ where: { guardId: { in: guardIds } } });
  if (created.rosterId) await prisma.roster.deleteMany({ where: { id: created.rosterId } });
  if (guardIds.length) {
    await prisma.smsLog.deleteMany({ where: { guardId: { in: guardIds } } });
    await prisma.guard.deleteMany({ where: { id: { in: guardIds } } });
  }
  await prisma.guardOtp.deleteMany({ where: { phone: { in: PHONES } } }).catch(() => {});
  if (created.siteId) await prisma.site.deleteMany({ where: { id: created.siteId } });
  if (created.companyB) {
    await prisma.setting.deleteMany({ where: { companyId: created.companyB } });
    await prisma.adminUser.deleteMany({ where: { companyId: created.companyB } });
    await prisma.company.deleteMany({ where: { id: created.companyB } });
  }
  if (created.setting === null) await prisma.setting.deleteMany({ where: { companyId: COMPANY, key: "staff_direct_messages" } });
  else if (created.setting !== undefined) await prisma.setting.update({ where: { companyId_key: { companyId: COMPANY, key: "staff_direct_messages" } }, data: { value: created.setting } });
}

async function main() {
  // ---- setup
  const prior = await prisma.setting.findUnique({ where: { companyId_key: { companyId: COMPANY, key: "staff_direct_messages" } } });
  created.setting = prior ? prior.value : null;
  await prisma.setting.deleteMany({ where: { companyId: COMPANY, key: "staff_direct_messages" } });

  const site = await prisma.site.create({ data: { companyId: COMPANY, name: `${TAG} Docklands`, address: "1 Harbour Esplanade, Docklands VIC" } });
  created.siteId = site.id;
  const mk = (i, companyId = COMPANY) => prisma.guard.create({ data: { companyId, firstName: `Msg${i}`, lastName: TAG, phone: PHONES[i] } });
  const g1 = await mk(0); const g2 = await mk(1); const g3 = await mk(2);
  created.guards.push(g1.id, g2.id, g3.id);
  const compB = await prisma.company.create({ data: { name: `${TAG} Other Co`, slug: TAG.toLowerCase() } });
  created.companyB = compB.id;
  const adminB = await prisma.adminUser.create({ data: { companyId: compB.id, email: `${TAG.toLowerCase()}@example.invalid`, name: "Other Admin", passwordHash: "x" } });
  const gB = await mk(3, compB.id);
  created.guards.push(gB.id);

  const day = 86_400_000;
  const roster = await prisma.roster.create({ data: { companyId: COMPANY, name: TAG, startDate: new Date(Date.now() - 7 * day), endDate: new Date(Date.now() + 7 * day), status: "PUBLISHED", publishedAt: new Date() } });
  created.rosterId = roster.id;
  for (const [g, offset] of [[g1, 2], [g2, -3]]) {
    const start = new Date(Date.now() + offset * day);
    await prisma.shift.create({ data: { rosterId: roster.id, companyId: COMPANY, guardId: g.id, siteId: site.id, startAt: start, endAt: new Date(start.getTime() + 8 * 3_600_000), status: "CONFIRMED", confirmCode: `${TAG}-${g.id}`.slice(0, 40), publishedAt: new Date() } });
  }

  const browser = await chromium.launch();
  const adminCtx = await browser.newContext();
  const adminUser = await signInAdmin(adminCtx);
  const A = cookie(adminCtx);
  const g1Ctx = await browser.newContext();
  await signInGuardCookie(g1Ctx, PHONES[0]);
  const G1 = cookie(g1Ctx);

  // ---- native-app sign-in (bearer)
  let since = fs.statSync(LOG).size;
  const otp = await fetch(`${BASE}/api/mobile/v1/auth/otp`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ phone: PHONES[1].replace("+61", "0") }) });
  check("mobile: request code", otp.status === 200);
  const code = await codeFor(PHONES[1], since);
  const bad = await fetch(`${BASE}/api/mobile/v1/auth/verify`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ phone: PHONES[1], code: code === "000000" ? "111111" : "000000" }) });
  check("mobile: wrong code refused", bad.status === 401);
  const verifyRes = await fetch(`${BASE}/api/mobile/v1/auth/verify`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ phone: PHONES[1], code, platform: "IOS", deviceName: "E2E iPhone" }) });
  const verify = await json(verifyRes);
  check("mobile: verify returns a bearer token and the guard", verifyRes.status === 201 && /^vgm_/.test(verify?.token) && verify?.guard?.id === g2.id, `status ${verifyRes.status}`);
  const G2 = bearer(verify.token);
  const me = await G2("/api/mobile/v1/me");
  check("mobile: GET /me with bearer", me.status === 200 && me.body?.guard?.id === g2.id && me.body?.session?.platform === "IOS");
  const mMe = await G2("/api/m/me");
  check("bearer works on existing /api/m endpoints", mMe.status === 200 && mMe.body?.guard?.id === g2.id);
  const mShifts = await G2("/api/m/shifts");
  check("bearer: /api/m/shifts", mShifts.status === 200);
  check("bad bearer refused (no cookie fallback)", (await bearer("vgm_" + "x".repeat(43))("/api/m/me")).status === 401 && (await bearer("garbage")("/api/messaging/conversations")).status === 401);
  check("tokens are not logged", !fs.readFileSync(LOG, "utf8").includes(verify.token));

  const t3 = await directToken(COMPANY, g3.id);
  const G3 = bearer(t3.token);
  const tB = await directToken(compB.id, gB.id);
  const GB = bearer(tB.token);

  // ---- admin -> guard DM (web cookie both sides)
  const dm1 = await A("/api/messaging/conversations", { method: "POST", body: { kind: "DIRECT", with: { type: "GUARD", id: g1.id } } });
  check("admin starts a DM with a guard", dm1.status === 201, `status ${dm1.status}`);
  const dm1Id = dm1.body.id; created.convIds.add(dm1Id);
  const again = await A("/api/messaging/conversations", { method: "POST", body: { kind: "DIRECT", with: { type: "GUARD", id: g1.id } } });
  check("starting the same DM again reuses it", again.status === 200 && again.body.id === dm1Id);
  const c1 = cid();
  const s1 = await A(`/api/messaging/conversations/${dm1Id}/messages`, { method: "POST", body: { clientId: c1, body: "Hi Msg0, <b>please</b> call the office." } });
  check("admin sends", s1.status === 201 && s1.body?.message?.seq > 0 && s1.body.message.mine);
  const s1b = await A(`/api/messaging/conversations/${dm1Id}/messages`, { method: "POST", body: { clientId: c1, body: "Hi Msg0, <b>please</b> call the office." } });
  check("resend with the same clientId is idempotent", s1b.status === 200 && s1b.body.duplicate === true && s1b.body.message.id === s1.body.message.id);
  const g1List = await G1("/api/messaging/conversations");
  const g1Row = g1List.body?.conversations?.find((c) => c.id === dm1Id);
  check("guard sees the DM with 1 unread", g1Row?.unread === 1 && g1Row.title === adminUser.name, JSON.stringify(g1Row?.unread));
  check("message body comes back as plain text", g1Row?.lastMessage?.preview.includes("<b>please</b>"));
  check("unread badge endpoint (guard)", (await G1("/api/messaging/unread")).body?.unread >= 1);
  const g1Page = await G1(`/api/messaging/conversations/${dm1Id}/messages`);
  check("guard reads the thread (1 message, not 2)", g1Page.body?.messages?.length === 1);
  const g1Reply = await G1(`/api/messaging/conversations/${dm1Id}/messages`, { method: "POST", body: { clientId: cid(), body: "Will do." } });
  check("guard replies (web)", g1Reply.status === 201);
  const adminRow = (await A("/api/messaging/conversations")).body.conversations.find((c) => c.id === dm1Id);
  check("admin sees 1 unread from the guard", adminRow?.unread === 1);
  const read = await G1(`/api/messaging/conversations/${dm1Id}/read`, { method: "POST", body: {} });
  check("guard marks read", read.status === 200 && read.body.unread === 0);
  check("read marker never goes backwards", (await G1(`/api/messaging/conversations/${dm1Id}/read`, { method: "POST", body: { seq: 1 } })).body.lastReadSeq === read.body.lastReadSeq);
  const ar = await A(`/api/messaging/conversations/${dm1Id}/read`, { method: "POST", body: { seq: g1Reply.body.message.seq } });
  check("admin marks read", ar.body.unread === 0);

  // ---- guard (bearer) -> admin DM
  const dm2 = await G2("/api/messaging/conversations", { method: "POST", body: { kind: "DIRECT", with: { type: "ADMIN", id: adminUser.id } } });
  check("guard (bearer) starts a DM with the office", dm2.status === 201, `status ${dm2.status} ${JSON.stringify(dm2.body)}`);
  const dm2Id = dm2.body.id; created.convIds.add(dm2Id);
  const c2 = cid();
  const g2s = await G2(`/api/messaging/conversations/${dm2Id}/messages`, { method: "POST", body: { clientId: c2, body: "Running 10 min late" } });
  check("guard (bearer) sends", g2s.status === 201);
  check("bearer resend is idempotent", (await G2(`/api/messaging/conversations/${dm2Id}/messages`, { method: "POST", body: { clientId: c2, body: "Running 10 min late" } })).body?.duplicate === true);
  const adminSees = (await A("/api/messaging/conversations")).body.conversations.find((c) => c.id === dm2Id);
  check("admin sees the guard's message unread", adminSees?.unread === 1 && adminSees.title.startsWith("Msg1"));
  const after = g2s.body.message.seq;

  // ---- push: device registered, then a message to them
  const reg = await G2("/api/mobile/v1/devices", { method: "POST", body: { token: `e2e-fcm-${randomBytes(12).toString("hex")}`, platform: "IOS", appVersion: "1.0.0" } });
  check("register a push device", reg.status === 201 && reg.body?.device?.platform === "IOS");

  // ---- SSE: guard (bearer) stream gets the admin's reply
  const ac = new AbortController();
  const sse = await fetch(`${BASE}/api/messaging/stream`, { headers: { authorization: `Bearer ${verify.token}`, accept: "text/event-stream" }, signal: ac.signal });
  check("SSE stream opens", sse.status === 200 && sse.headers.get("content-type")?.startsWith("text/event-stream"));
  const reader = sse.body.getReader();
  let buf = "";
  const ready = (async () => {
    while (!buf.includes("event: ready")) { const { value, done } = await reader.read(); if (done) break; buf += new TextDecoder().decode(value); }
  })();
  await Promise.race([ready, sleep(5000)]);
  since = fs.statSync(LOG).size;
  const reply = await A(`/api/messaging/conversations/${dm2Id}/messages`, { method: "POST", body: { clientId: cid(), body: "Thanks, noted." } });
  check("admin replies", reply.status === 201);
  const got = await Promise.race([
    (async () => {
      while (true) {
        const { value, done } = await reader.read();
        if (done) return false;
        buf += new TextDecoder().decode(value);
        if (buf.includes(`id: ${reply.body.message.seq}\nevent: message`) && buf.includes("Thanks, noted.")) return true;
      }
    })(),
    sleep(10_000).then(() => false),
  ]);
  check("SSE delivers the new message", got);
  ac.abort();
  await sleep(500);
  const logged = fs.readFileSync(LOG).subarray(since).toString("utf8");
  check("push mock logged for the unread recipient's device", logged.includes(`[push] -> guard ${g2.id} (IOS`) && logged.includes("Thanks, noted."), logged.split("\n").find((l) => l.includes("[push]")) || "no [push] line");
  check("push log has no device token", !logged.includes("e2e-fcm-"));
  const sync = await G2(`/api/messaging/conversations/${dm2Id}/messages?after=${after}`);
  check("cursor sync: ?after returns only the new message", sync.body?.messages?.length === 1 && sync.body.messages[0].body === "Thanks, noted.");
  const older = await G2(`/api/messaging/conversations/${dm2Id}/messages?before=${reply.body.message.seq}&limit=1`);
  check("cursor sync: ?before pages back", older.body?.messages?.length === 1 && older.body.messages[0].seq === after && older.body.hasMore === false);

  // muted members aren't pushed
  await G2(`/api/messaging/conversations/${dm2Id}`, { method: "PATCH", body: { mutedUntil: new Date(Date.now() + 3_600_000).toISOString() } });
  since = fs.statSync(LOG).size;
  await A(`/api/messaging/conversations/${dm2Id}/messages`, { method: "POST", body: { clientId: cid(), body: "Muted ping" } });
  await sleep(300);
  check("muted conversation: no push", !fs.readFileSync(LOG).subarray(since).toString("utf8").includes(`[push] -> guard ${g2.id}`));

  // ---- edit and delete
  const edit = await A(`/api/messaging/messages/${reply.body.message.id}`, { method: "PATCH", body: { body: "Thanks, noted. See you at 6." } });
  check("sender edits within 15 minutes", edit.status === 200 && edit.body.message.editedAt);
  check("others can't edit", (await G2(`/api/messaging/messages/${reply.body.message.id}`, { method: "PATCH", body: { body: "hacked" } })).status === 403);
  const changed = await G2(`/api/messaging/conversations/${dm2Id}/messages?after=${reply.body.message.seq}&changedSince=${encodeURIComponent(sync.body.serverTime)}`);
  check("changedSince returns the edit", changed.body?.changed?.some((m) => m.id === reply.body.message.id && m.body.includes("See you at 6")));
  const del = await G2(`/api/messaging/messages/${g2s.body.message.id}`, { method: "DELETE" });
  check("sender deletes: shown as deleted with no body", del.status === 200 && del.body.message.deleted && del.body.message.body === "");
  check("guard can't delete the office's message", (await G2(`/api/messaging/messages/${reply.body.message.id}`, { method: "DELETE" })).status === 403);

  // ---- staff to staff
  const s2s = await G2("/api/messaging/conversations", { method: "POST", body: { kind: "DIRECT", with: { type: "GUARD", id: g1.id } } });
  check("staff-to-staff blocked by default", s2s.status === 403);
  check("guard contacts exclude colleagues by default", (await G2("/api/messaging/contacts")).body.people.every((p) => p.type === "ADMIN"));
  check("staff can't create groups", (await G2("/api/messaging/conversations", { method: "POST", body: { kind: "GROUP", title: "x", members: [{ type: "GUARD", id: g1.id }] } })).status === 403);
  await A("/api/settings", { method: "PATCH", body: { staff_direct_messages: "true" } });
  const s2sOk = await G2("/api/messaging/conversations", { method: "POST", body: { kind: "DIRECT", with: { type: "GUARD", id: g1.id } } });
  check("staff-to-staff allowed with the setting", s2sOk.status === 201);
  created.convIds.add(s2sOk.body?.id);
  check("staff-to-staff send", (await G2(`/api/messaging/conversations/${s2sOk.body.id}/messages`, { method: "POST", body: { clientId: cid(), body: "Swap Saturday?" } })).status === 201);
  await A("/api/settings", { method: "PATCH", body: { staff_direct_messages: "false" } });
  check("staff thread closes when the setting is turned off", (await G1(`/api/messaging/conversations/${s2sOk.body.id}/messages`, { method: "POST", body: { clientId: cid(), body: "Yes" } })).status === 403);

  // ---- site channel and announcement with acknowledgement
  const siteCh = await A("/api/messaging/conversations", { method: "POST", body: { kind: "SITE", siteId: site.id } });
  check("admin creates the site channel", siteCh.status === 201);
  created.convIds.add(siteCh.body.id);
  await A(`/api/messaging/conversations/${siteCh.body.id}/messages`, { method: "POST", body: { clientId: cid(), body: "Gate code changes tonight." } });
  const g1SiteList = (await G1("/api/messaging/conversations")).body.conversations.map((c) => c.id);
  check("rostered guards are in the site channel", g1SiteList.includes(siteCh.body.id) && (await G2("/api/messaging/conversations")).body.conversations.some((c) => c.id === siteCh.body.id));
  check("unrostered guard isn't", !(await G3("/api/messaging/conversations")).body.conversations.some((c) => c.id === siteCh.body.id) && (await G3(`/api/messaging/conversations/${siteCh.body.id}/messages`)).status === 404);
  check("guards can post in the site channel", (await G1(`/api/messaging/conversations/${siteCh.body.id}/messages`, { method: "POST", body: { clientId: cid(), body: "Got it" } })).status === 201);

  const ann = await A("/api/messaging/conversations", { method: "POST", body: { kind: "ANNOUNCEMENT", title: `${TAG} site notices`, siteId: site.id } });
  check("admin creates an announcement channel", ann.status === 201);
  created.convIds.add(ann.body.id);
  const post = await A(`/api/messaging/conversations/${ann.body.id}/messages`, { method: "POST", body: { clientId: cid(), body: "New site instructions: sign the visitor book.", requiresAck: true } });
  check("admin posts an announcement needing acknowledgement", post.status === 201 && post.body.message.requiresAck);
  check("guards can't post announcements", (await G1(`/api/messaging/conversations/${ann.body.id}/messages`, { method: "POST", body: { clientId: cid(), body: "hi" } })).status === 403);
  check("ack only on announcements", (await A(`/api/messaging/conversations/${dm1Id}/messages`, { method: "POST", body: { clientId: cid(), body: "x", requiresAck: true } })).status === 400);
  const g1Ann = await G1(`/api/messaging/conversations/${ann.body.id}/messages`);
  check("guard sees the announcement, not yet acknowledged", g1Ann.body?.messages?.[0]?.acknowledgedAt === null);
  const ack = await G1(`/api/messaging/messages/${post.body.message.id}/ack`, { method: "POST" });
  check("guard acknowledges", ack.status === 200 && ack.body.acknowledgedAt);
  check("acknowledging twice is harmless", (await G1(`/api/messaging/messages/${post.body.message.id}/ack`, { method: "POST" })).status === 200);
  const acks = await A(`/api/messaging/messages/${post.body.message.id}/acks`);
  const byId = new Map((acks.body?.people ?? []).map((p) => [p.guardId, p]));
  check("admin sees who has acknowledged", acks.body?.acknowledged === 1 && byId.get(g1.id)?.acknowledgedAt && byId.get(g2.id)?.acknowledgedAt === null && !byId.has(g3.id), JSON.stringify(acks.body && { total: acks.body.total, acknowledged: acks.body.acknowledged }));
  check("guards can't see the ack list", (await G1(`/api/messaging/messages/${post.body.message.id}/acks`)).status === 403);

  // ---- attachments
  const up = await G1("/api/messaging/attachments", { method: "POST", multipart: { file: { name: "gate.png", mimeType: "image/png", buffer: PNG } } });
  check("guard uploads a photo", up.status === 201 && up.body?.mime === "image/png");
  const fake = await G1("/api/messaging/attachments", { method: "POST", multipart: { file: { name: "evil.png", mimeType: "image/png", buffer: Buffer.from("<html><script>alert(1)</script></html>") } } });
  check("a disguised HTML file is refused", fake.status === 400);
  check("someone else can't attach your upload", (await A(`/api/messaging/conversations/${dm1Id}/messages`, { method: "POST", body: { clientId: cid(), body: "x", attachmentIds: [up.body.id] } })).status === 400);
  const withFile = await G1(`/api/messaging/conversations/${dm1Id}/messages`, { method: "POST", body: { clientId: cid(), body: "Gate photo", attachmentIds: [up.body.id] } });
  check("guard sends a message with the photo", withFile.status === 201 && withFile.body.message.attachments.length === 1);
  const fileUrl = withFile.body.message.attachments[0].url;
  const adminFile = await A(fileUrl);
  check("member downloads the attachment", adminFile.status === 200 && adminFile.headers["content-type"] === "image/png" && adminFile.headers["x-content-type-options"] === "nosniff");
  check("non-member refused the attachment", (await G2(fileUrl)).status === 404 && (await G3(fileUrl)).status === 404);
  check("other company refused the attachment", (await GB(fileUrl)).status === 404);

  // ---- cross-company isolation
  check("other company can't read our conversation", (await GB(`/api/messaging/conversations/${dm1Id}`)).status === 404 && (await GB(`/api/messaging/conversations/${dm1Id}/messages`)).status === 404);
  check("other company can't post into it", (await GB(`/api/messaging/conversations/${dm1Id}/messages`, { method: "POST", body: { clientId: cid(), body: "x" } })).status === 404);
  check("other company can't DM our admin", (await GB("/api/messaging/conversations", { method: "POST", body: { kind: "DIRECT", with: { type: "ADMIN", id: adminUser.id } } })).status === 404);
  const bContacts = await GB("/api/messaging/contacts");
  check("other company's contacts are their own", bContacts.body.people.length === 1 && bContacts.body.people[0].id === adminB.id);
  check("other company's list is empty", (await GB("/api/messaging/conversations")).body.conversations.length === 0);
  check("other company can't ack our announcement", (await GB(`/api/messaging/messages/${post.body.message.id}/ack`, { method: "POST" })).status === 404);
  check("admin can't see another company's guard devices", (await A(`/api/guards/${gB.id}/devices`)).status === 404);

  // ---- rate limit (30 sends a minute)
  let limited = false;
  for (let i = 0; i < 32 && !limited; i++) {
    const r = await G3("/api/messaging/conversations", { method: "POST", body: { kind: "DIRECT", with: { type: "ADMIN", id: adminUser.id } } });
    created.convIds.add(r.body?.id);
    const s = await G3(`/api/messaging/conversations/${r.body.id}/messages`, { method: "POST", body: { clientId: cid(), body: `n${i}` } });
    if (s.status === 429) limited = true;
  }
  check("sends are rate limited", limited);

  // ---- UI: console and staff app
  const page = await adminCtx.newPage();
  await page.setViewportSize({ width: 1280, height: 860 });
  await page.goto(`${BASE}/messages?c=${dm1Id}`);
  await page.waitForSelector('[data-testid="message"]', { timeout: 20_000 });
  await page.fill('[data-testid="composer-input"]', "Sent from the console UI");
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => [...document.querySelectorAll('[data-testid="message"]')].some((e) => e.textContent.includes("Sent from the console UI")), null, { timeout: 10_000 });
  check("console: thread renders and sends", true);
  check("console: message HTML is shown as text", (await page.locator("b", { hasText: "please" }).count()) === 0);
  await page.screenshot({ path: `${SHOTS}/e2e-messaging-console.png` });
  await page.goto(`${BASE}/messages?c=${ann.body.id}`);
  await page.click('[data-testid="ack-status"]');
  await page.waitForSelector('[data-testid="ack-list"]');
  check("console: acknowledgement list", (await page.textContent('[data-testid="ack-list"]')).includes("Msg0"));
  const navBadge = await page.locator('a[href="/messages"]').first().textContent();
  check("console: Messages in the navigation", /Messages/.test(navBadge || ""));

  const mPage = await g1Ctx.newPage();
  await mPage.setViewportSize({ width: 390, height: 844 });
  await mPage.goto(`${BASE}/m/messages`);
  await mPage.waitForSelector('[data-testid="conversation-row"]', { timeout: 20_000 });
  check("staff app: Messages tab and list", (await mPage.locator('nav a[href="/m/messages"]').count()) === 1);
  const noHScroll = await mPage.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
  check("staff app: no horizontal scroll at 390px", noHScroll);
  await mPage.goto(`${BASE}/m/messages/${dm1Id}`);
  await mPage.waitForSelector('[data-testid="message"]', { timeout: 20_000 });
  check("staff app: sees the console's message", (await mPage.textContent('[data-testid="thread"]')).includes("Sent from the console UI"));
  // offline queue: send while offline, then reconnect
  await g1Ctx.setOffline(true);
  await mPage.fill('[data-testid="composer-input"]', "Written with no signal");
  await mPage.click('button[aria-label="Send"]');
  await mPage.waitForSelector('[data-testid="pending-message"]', { timeout: 5_000 });
  check("staff app: offline message is queued on the phone", true);
  await g1Ctx.setOffline(false);
  await mPage.evaluate(() => window.dispatchEvent(new Event("online")));
  await mPage.waitForFunction(() => !document.querySelector('[data-testid="pending-message"]'), null, { timeout: 20_000 });
  const sentOffline = await prisma.message.count({ where: { conversationId: dm1Id, body: "Written with no signal" } });
  check("staff app: queued message sent once on reconnect", sentOffline === 1);
  await mPage.screenshot({ path: `${SHOTS}/e2e-messaging-staff.png` });
  await mPage.goto(`${BASE}/m/messages/${ann.body.id}`);
  await mPage.waitForSelector('[data-testid="message"]', { timeout: 20_000 });
  check("staff app: announcement shows acknowledged, no composer", (await mPage.textContent('[data-testid="thread"]')).includes("Acknowledged") && (await mPage.locator('[data-testid="composer"]').count()) === 0);

  // ---- admin revokes, logout, deactivation
  const devices = await A(`/api/guards/${g2.id}/devices`);
  check("admin sees the guard's app sign-ins", devices.body?.sessions?.some((s) => s.id === verify.sessionId) && devices.body.devices.length === 1);
  const rv = await A(`/api/guards/${g2.id}/devices?session=${verify.sessionId}`, { method: "DELETE" });
  check("admin revokes the session", rv.status === 200);
  check("revoked bearer token gets 401", (await G2("/api/mobile/v1/me")).status === 401 && (await G2("/api/messaging/conversations")).status === 401 && (await G2("/api/m/shifts")).status === 401);
  const lo = await G3("/api/mobile/v1/auth/logout", { method: "POST", body: {} });
  check("logout ends the token", lo.status === 200 && (await G3("/api/mobile/v1/me")).status === 401);
  const t3b = await directToken(COMPANY, g3.id);
  await prisma.deviceToken.create({ data: { companyId: COMPANY, ownerType: "GUARD", guardId: g3.id, platform: "ANDROID", token: `e2e-fcm-${randomBytes(8).toString("hex")}` } });
  const deact = await A(`/api/guards/${g3.id}`, { method: "PATCH", body: { active: false } });
  check("deactivate a guard", deact.status === 200);
  const s3 = await prisma.mobileSession.findUnique({ where: { id: t3b.sessionId } });
  check("deactivation revokes app sessions and devices", Boolean(s3?.revokedAt) && (await prisma.deviceToken.count({ where: { guardId: g3.id } })) === 0 && (await bearer(t3b.token)("/api/mobile/v1/me")).status === 401);
  const expired = await directToken(COMPANY, g1.id);
  await prisma.mobileSession.update({ where: { id: expired.sessionId }, data: { expiresAt: new Date(Date.now() - 1000) } });
  check("expired bearer token gets 401", (await bearer(expired.token)("/api/m/me")).status === 401);
  await browser.close();
}

try {
  await main();
} catch (e) {
  console.error(e);
  check("ran to completion", false, e instanceof Error ? e.message : String(e));
} finally {
  await cleanup().catch((e) => console.error("cleanup failed:", e));
  await prisma.$disconnect();
}
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
