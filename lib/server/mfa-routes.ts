// Request handling for /api/account/mfa (admins) and /api/client/account/mfa
// (client portal users): status, start, confirm, disable, new recovery codes.
import { NextResponse } from "next/server";
import { z } from "zod";
import bcrypt from "bcryptjs";
import { prisma } from "@/lib/prisma";
import { audit, type ActorType } from "@/lib/server/audit";
import { confirmEnrolment, disableMfa, forgetMfa, getFactor, regenerateRecoveryCodes, startEnrolment, verifySecondFactor, type MfaUser } from "@/lib/server/mfa";

export interface MfaAccount extends MfaUser { name: string; passwordHash: string }

const body = z.discriminatedUnion("action", [
  z.object({ action: z.literal("start") }),
  z.object({ action: z.literal("confirm"), code: z.string().trim().min(6).max(12) }),
  z.object({ action: z.literal("disable"), password: z.string().min(1).max(200), code: z.string().trim().min(6).max(16) }),
  z.object({ action: z.literal("recovery_codes"), code: z.string().trim().min(6).max(16) }),
]);

const err = (message: string, status = 400) => NextResponse.json({ error: message }, { status });

export async function mfaStatus(u: MfaAccount, extra: Record<string, unknown> = {}) {
  const f = await getFactor(u.type, u.id);
  return NextResponse.json({ enabled: Boolean(f?.enabledAt), enabledAt: f?.enabledAt ?? null, recoveryCodesLeft: f?.enabledAt ? f.recoveryCodes.length : 0, ...extra });
}

export async function mfaAction(u: MfaAccount, req: Request) {
  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return err(parsed.error.issues[0]?.message || "validation");
  const d = parsed.data;
  const actor = { companyId: u.companyId, actorType: (u.type === "ADMIN" ? "ADMIN" : "CLIENT") as ActorType, actorId: u.id, actorName: u.name, targetType: u.type, targetId: u.id };
  const prefix = u.type === "ADMIN" ? "admin" : "client";

  if (d.action === "start") {
    const r = await startEnrolment(u);
    if ("error" in r) return err(r.error, 409);
    return NextResponse.json(r);
  }
  if (d.action === "confirm") {
    const r = await confirmEnrolment(u, d.code);
    if ("error" in r) return err(r.error, r.status);
    forgetMfa(u.id);
    await audit({ ...actor, action: `${prefix}.mfa_enabled`, summary: `${u.name} turned on two-step sign-in` });
    return NextResponse.json(r);
  }
  // Both remaining actions need a working code (TOTP or recovery).
  const check = await verifySecondFactor(u.type, u.id, d.code);
  if (!check.ok) return err(check.reason === "rate_limited" ? "Too many codes tried. Wait 15 minutes and try again." : check.reason === "not_enrolled" ? "Two-step sign-in isn't on." : "That code isn't right.", check.reason === "rate_limited" ? 429 : 400);
  if (d.action === "disable") {
    if (!(await bcrypt.compare(d.password, u.passwordHash))) {
      await audit({ ...actor, action: `${prefix}.mfa_disable_failed`, summary: `Wrong password when turning off two-step sign-in` });
      return err("That password isn't right.");
    }
    await disableMfa(u.type, u.id);
    forgetMfa(u.id);
    await audit({ ...actor, action: `${prefix}.mfa_disabled`, summary: `${u.name} turned off two-step sign-in` });
    return NextResponse.json({ ok: true });
  }
  const codes = await regenerateRecoveryCodes(u.type, u.id);
  await audit({ ...actor, action: `${prefix}.mfa_recovery_regenerated`, summary: `${u.name} made new recovery codes` });
  return NextResponse.json({ recoveryCodes: codes });
}

export async function adminAccount(userId: string): Promise<MfaAccount | null> {
  const a = await prisma.adminUser.findUnique({ where: { id: userId } });
  return a ? { type: "ADMIN", id: a.id, companyId: a.companyId, email: a.email, name: a.name, passwordHash: a.passwordHash } : null;
}

export async function clientAccount(userId: string): Promise<MfaAccount | null> {
  const c = await prisma.clientUser.findUnique({ where: { id: userId } });
  return c ? { type: "CLIENT", id: c.id, companyId: c.companyId, email: c.email, name: c.name, passwordHash: c.passwordHash } : null;
}
