// Platform pieces that need the database: the shared rate limiter, MFA
// replay and recovery codes, API key auth and scopes, pagination, audit.
import { beforeAll, describe, expect, it } from "vitest";
import { prisma } from "@/lib/prisma";
import { clear, hit } from "@/lib/rate-limit";
import { audit } from "@/lib/server/audit";
import { confirmEnrolment, startEnrolment, verifySecondFactor, issueTicket } from "@/lib/server/mfa";
import { completeMfa } from "@/lib/server/sign-in";
import { decrypt } from "@/lib/crypto";
import { hotp, base32Decode, stepAt } from "@/lib/platform/totp";
import { apiKey, asAdmin, asBearer, call, seedCompany, type Seeded } from "./harness";
import * as v1Shifts from "@/app/api/v1/shifts/route";
import * as v1Employees from "@/app/api/v1/employees/route";
import * as v1Timesheets from "@/app/api/v1/timesheets/route";
import * as v1Webhooks from "@/app/api/v1/webhooks/route";
import * as settings from "@/app/api/settings/route";
import * as guards from "@/app/api/guards/route";
import * as accountMfa from "@/app/api/account/mfa/route";

let A: Seeded;
beforeAll(async () => { A = await seedCompany("Platform"); });

describe("Postgres rate limiter", () => {
  it("counts atomically under concurrency", async () => {
    const key = `test:concurrency:${Date.now()}`;
    const results = await Promise.all(Array.from({ length: 40 }, () => hit(key, 25, 60_000)));
    expect(results.filter((r) => r.ok)).toHaveLength(25);
    expect(new Set(results.map((r) => r.count)).size).toBe(40); // every hit saw a distinct count
    const row = await prisma.rateLimit.findMany({ where: { key } });
    expect(row).toHaveLength(1);
    expect(row[0].count).toBe(40);
    await clear(key);
    expect((await hit(key, 25, 60_000)).count).toBe(1);
    await clear(key);
  });

  it("starts a new window when the old one ends", async () => {
    const key = `test:window:${Date.now()}`;
    const t = Math.floor(Date.now() / 10_000) * 10_000;
    expect((await hit(key, 1, 10_000, t)).ok).toBe(true);
    expect((await hit(key, 1, 10_000, t + 5)).ok).toBe(false);
    expect((await hit(key, 1, 10_000, t + 10_000)).ok).toBe(true);
    await clear(key);
  });
});

describe("MFA", () => {
  const code = (secret: string, ms = Date.now()) => hotp(base32Decode(secret), stepAt(ms));

  it("enrols, refuses a replayed code, accepts each recovery code once", async () => {
    const u = { type: "ADMIN" as const, id: A.manager.id, companyId: A.companyId, email: A.manager.email };
    const s = await startEnrolment(u);
    if ("error" in s) throw new Error(s.error);
    expect("error" in (await confirmEnrolment(u, "000000"))).toBe(true);
    const first = await confirmEnrolment(u, code(s.secret));
    if ("error" in first) throw new Error(first.error);
    expect(first.recoveryCodes).toHaveLength(10);
    const stored = await prisma.mfaFactor.findUniqueOrThrow({ where: { userType_userId: { userType: "ADMIN", userId: u.id } } });
    expect(decrypt(stored.secretEnc)).toBe(s.secret);
    expect(stored.recoveryCodes.some((h) => first.recoveryCodes.includes(h))).toBe(false); // hashed

    // The code used to confirm can't be used again; the next step's can.
    expect((await verifySecondFactor("ADMIN", u.id, code(s.secret))).ok).toBe(false);
    expect((await verifySecondFactor("ADMIN", u.id, code(s.secret, Date.now() + 30_000))).ok).toBe(true);
    expect((await verifySecondFactor("ADMIN", u.id, code(s.secret, Date.now() + 30_000))).ok).toBe(false);

    const rc = first.recoveryCodes[0];
    const used = await verifySecondFactor("ADMIN", u.id, rc.toUpperCase());
    expect(used).toEqual({ ok: true, method: "recovery", recoveryLeft: 9 });
    expect((await verifySecondFactor("ADMIN", u.id, rc)).ok).toBe(false);

    // Two sign-ins racing with the same recovery code: exactly one wins.
    const rc2 = first.recoveryCodes[1];
    const race = await Promise.all([verifySecondFactor("ADMIN", u.id, rc2), verifySecondFactor("ADMIN", u.id, rc2)]);
    expect(race.filter((r) => r.ok)).toHaveLength(1);
    await clear(`mfa:ADMIN:${u.id}`);
  });

  it("rate limits wrong codes, even when the right one follows", async () => {
    const f = await prisma.mfaFactor.findUniqueOrThrow({ where: { userType_userId: { userType: "ADMIN", userId: A.manager.id } } });
    await clear(`mfa:ADMIN:${A.manager.id}`);
    for (let i = 0; i < 5; i++) expect((await verifySecondFactor("ADMIN", A.manager.id, "123456")).ok).toBe(false);
    const secret = decrypt(f.secretEnc);
    const r = await verifySecondFactor("ADMIN", A.manager.id, code(secret, Date.now() + 60_000));
    expect(r).toEqual({ ok: false, reason: "rate_limited" });
    await clear(`mfa:ADMIN:${A.manager.id}`);
  });

  it("issues no session for a ticket after a password reset", async () => {
    const ticket = issueTicket("ADMIN", A.manager.id, 0);
    await prisma.adminUser.update({ where: { id: A.manager.id }, data: { tokenVersion: 1 } });
    await expect(completeMfa(ticket, "123456", undefined)).rejects.toThrow("MFA_EXPIRED");
    await prisma.adminUser.update({ where: { id: A.manager.id }, data: { tokenVersion: 0 } });
    await expect(completeMfa("garbage.ticket", "123456", undefined)).rejects.toThrow("MFA_EXPIRED");
  });

  it("require_mfa blocks admins without it until they enrol", async () => {
    // The owner must be enrolled before turning the policy on.
    asAdmin({ ...A.owner, companyId: A.companyId });
    expect((await call(settings.PATCH, { method: "PATCH", body: { require_mfa: "true" } })).status).toBe(400);
    const s = await startEnrolment({ type: "ADMIN", id: A.owner.id, companyId: A.companyId, email: A.owner.email });
    if ("error" in s) throw new Error(s.error);
    await confirmEnrolment({ type: "ADMIN", id: A.owner.id, companyId: A.companyId, email: A.owner.email }, code(s.secret));
    expect((await call(settings.PATCH, { method: "PATCH", body: { require_mfa: "true" } })).status).toBe(200);
    expect((await call(guards.GET, { path: "/api/guards" })).status).toBe(200);

    // A second manager without MFA is blocked everywhere but enrolment.
    const m2 = await prisma.adminUser.create({ data: { email: `m2-${Date.now()}@platform.test`, passwordHash: "x", name: "Manager two", role: "MANAGER", companyId: A.companyId } });
    asAdmin({ ...m2, companyId: A.companyId });
    const blocked = await call(guards.GET, { path: "/api/guards" });
    expect(blocked.status).toBe(403);
    expect(blocked.json.code).toBe("mfa_enrolment_required");
    expect((await call(accountMfa.GET)).status).toBe(200);
    const st = await call(accountMfa.POST, { method: "POST", body: { action: "start" } });
    expect(st.status).toBe(200);
    expect((await call(accountMfa.POST, { method: "POST", body: { action: "confirm", code: code(st.json.secret as string) } })).status).toBe(200);
    expect((await call(guards.GET, { path: "/api/guards" })).status).toBe(200);

    const ev = await prisma.auditEvent.findMany({ where: { companyId: A.companyId, action: { in: ["settings.updated", "admin.mfa_enabled"] } } });
    expect(ev.some((e) => e.action === "settings.updated" && JSON.stringify(e.meta).includes("require_mfa"))).toBe(true);
    expect(ev.some((e) => e.action === "admin.mfa_enabled" && e.actorId === m2.id)).toBe(true);
    asAdmin({ ...A.owner, companyId: A.companyId });
    await call(settings.PATCH, { method: "PATCH", body: { require_mfa: "false" } });
  });
});

describe("public API", () => {
  it("rejects missing, malformed, revoked and expired keys with 401", async () => {
    asBearer("nope");
    expect((await call(v1Employees.GET, { path: "/api/v1/employees" })).status).toBe(401);
    const revoked = await apiKey(A.companyId, ["employees:read"], { revokedAt: new Date() });
    asBearer(revoked.key);
    const r = await call(v1Employees.GET, { path: "/api/v1/employees" });
    expect(r.status).toBe(401);
    expect(r.json).toEqual({ error: { code: "unauthorized", message: "This API key has been revoked." } });
    const expired = await apiKey(A.companyId, ["employees:read"], { expiresAt: new Date(Date.now() - 1000) });
    asBearer(expired.key);
    expect((await call(v1Employees.GET, { path: "/api/v1/employees" })).status).toBe(401);
    // A right-looking key with the wrong secret.
    asBearer(A.key.key.slice(0, -1) + (A.key.key.endsWith("a") ? "b" : "a"));
    expect((await call(v1Employees.GET, { path: "/api/v1/employees" })).status).toBe(401);
  });

  it("enforces scopes", async () => {
    const ro = await apiKey(A.companyId, ["shifts:read"]);
    asBearer(ro.key);
    expect((await call(v1Shifts.GET, { path: "/api/v1/shifts" })).status).toBe(200);
    const w = await call(v1Shifts.POST, { method: "POST", path: "/api/v1/shifts", body: { siteId: A.site.id, startAt: new Date().toISOString(), endAt: new Date(Date.now() + 3_600_000).toISOString() } });
    expect(w.status).toBe(403);
    expect((w.json.error as { code: string }).code).toBe("forbidden");
    expect((await call(v1Employees.GET, { path: "/api/v1/employees" })).status).toBe(403);
    expect((await call(v1Webhooks.GET, { path: "/api/v1/webhooks" })).status).toBe(403);
  });

  it("creates a shift through the conflict gate and pages results", async () => {
    asBearer(A.key.key);
    const base = Date.now() + 3 * 86_400_000;
    const make = (h: number) => call(v1Shifts.POST, { method: "POST", path: "/api/v1/shifts", body: { siteId: A.site.id, startAt: new Date(base + h * 3_600_000).toISOString(), endAt: new Date(base + (h + 2) * 3_600_000).toISOString() } });
    for (const h of [0, 3, 6]) expect((await make(h)).status).toBe(201);
    // Double booking the same employee is blocked.
    const one = await call(v1Shifts.POST, { method: "POST", path: "/api/v1/shifts", body: { siteId: A.site.id, employeeId: A.guard.id, startAt: new Date(base).toISOString(), endAt: new Date(base + 2 * 3_600_000).toISOString() } });
    expect(one.status).toBe(201);
    const clash = await call(v1Shifts.POST, { method: "POST", path: "/api/v1/shifts", body: { siteId: A.site.id, employeeId: A.guard.id, startAt: new Date(base + 3_600_000).toISOString(), endAt: new Date(base + 3 * 3_600_000).toISOString() } });
    expect(clash.status).toBe(409);

    const seen: string[] = [];
    let cursor: string | null = null;
    for (let i = 0; i < 10; i++) {
      const page: Awaited<ReturnType<typeof call>> = await call(v1Shifts.GET, { path: `/api/v1/shifts?limit=2${cursor ? `&cursor=${cursor}` : ""}` });
      expect(page.status).toBe(200);
      const ids = (page.json.data as { id: string }[]).map((s) => s.id);
      expect(ids.length).toBeLessThanOrEqual(2);
      seen.push(...ids);
      cursor = page.json.nextCursor as string | null;
      if (!cursor) break;
    }
    expect(new Set(seen).size).toBe(seen.length);
    expect(seen.length).toBe(5); // seeded shift + 4 created
    expect((await call(v1Shifts.GET, { path: "/api/v1/shifts?limit=500" })).status).toBe(400);
    expect((await call(v1Shifts.GET, { path: "/api/v1/shifts?cursor=%%%" })).status).toBe(400);
  });

  it("returns approved timesheets with worked hours", async () => {
    asBearer(A.key.key);
    const r = await call(v1Timesheets.GET, { path: "/api/v1/timesheets" });
    expect(r.status).toBe(200);
    const ts = (r.json.data as { shiftId: string; workedHours: number }[]).find((t) => t.shiftId === A.shift.id);
    expect(ts?.workedHours).toBe(8);
  });

  it("refuses a webhook URL on a private network in production", async () => {
    asBearer(A.key.key);
    const env = process.env as Record<string, string | undefined>;
    const prev = env.NODE_ENV;
    env.NODE_ENV = "production";
    try {
      const r = await call(v1Webhooks.POST, { method: "POST", path: "/api/v1/webhooks", body: { url: "https://127.0.0.1/hook", events: ["shift.created"] } });
      expect(r.status).toBe(400);
      const h = await call(v1Webhooks.POST, { method: "POST", path: "/api/v1/webhooks", body: { url: "http://example.com/hook", events: ["shift.created"] } });
      expect(h.status).toBe(400);
    } finally {
      env.NODE_ENV = prev;
    }
  });
});

describe("audit", () => {
  it("never throws, even for a malformed event", async () => {
    await expect(audit({ companyId: A.companyId, actorType: "SYSTEM", action: "Not A Valid Action", summary: "x" })).resolves.toBeUndefined();
    await expect(audit({ companyId: "", actorType: "SYSTEM", action: "test.empty", summary: "x" })).resolves.toBeUndefined();
  });

  it("redacts secret-looking fields", async () => {
    await audit({ companyId: A.companyId, actorType: "SYSTEM", action: "test.redact", summary: "r", meta: { password: "hunter2", keys: ["a"], nested: { apiToken: "t" } } });
    const e = await prisma.auditEvent.findFirstOrThrow({ where: { companyId: A.companyId, action: "test.redact" } });
    expect(JSON.stringify(e.meta)).not.toContain("hunter2");
    expect(JSON.stringify(e.meta)).not.toContain('"t"');
    expect((e.meta as { keys: string[] }).keys).toEqual(["a"]);
  });
});
