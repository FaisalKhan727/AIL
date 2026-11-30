import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { jsonError, requireAdmin } from "@/lib/api";
import { employeeLimit } from "@/lib/server/subscription";
import { guardUpdateSchema } from "@/lib/validators";
import { adoptLegacyLicence, licenceInclude, serialiseLicence } from "@/lib/server/licences";
import { revokeGuardMobileAccess } from "@/lib/mobile/session";
import { forgetGuard } from "@/lib/messaging/server";
import { auditAdmin } from "@/lib/server/audit";
import { startChecklist } from "@/lib/server/hr";
import { log } from "@/lib/log";

async function ensureGuardInCompany(id: string, companyId: string) {
  const g = await prisma.guard.findFirst({ where: { id, companyId } });
  return g;
}

export async function GET(_req: Request, { params }: { params: { id: string } }) {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  const guard = await prisma.guard.findFirst({
    where: { id: params.id, companyId: auth.companyId },
    include: {
      shifts: {
        orderBy: { startAt: "desc" },
        take: 50,
        include: { site: true, roster: true },
      },
      smsLogs: { orderBy: { receivedAt: "desc" }, take: 50 },
      licences: { include: licenceInclude, orderBy: { expiryDate: "asc" } },
    },
  });
  if (!guard) return jsonError("not found", 404);
  return NextResponse.json({ ...guard, licences: guard.licences.map((l) => serialiseLicence(l)) });
}

export async function PATCH(req: Request, { params }: { params: { id: string } }) {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  const current = await ensureGuardInCompany(params.id, auth.companyId);
  if (!current) return jsonError("not found", 404);
  const before = current;
  const body = await req.json().catch(() => null);
  const parsed = guardUpdateSchema.safeParse(body);
  if (!parsed.success) return jsonError("validation", 400, parsed.error.flatten());
  const data = parsed.data;
  if (data.active === true && !current.active) {
    const over = await employeeLimit(auth.companyId);
    if (over) return over;
  }
  try {
    const guard = await prisma.guard.update({
      where: { id: params.id },
      data: {
        firstName: data.firstName,
        lastName: data.lastName,
        phone: data.phone,
        email: data.email,
        licenceNumber: data.licenceNumber,
        licenceExpiry: data.licenceExpiry ? new Date(data.licenceExpiry) : undefined,
        payRate: data.payRate?.toString(),
        employmentType: data.employmentType,
        permanentNight: data.permanentNight,
        isSupervisor: data.isSupervisor,
        allowances: data.allowances,
        payrollRef: data.payrollRef,
        notes: data.notes,
        active: data.active,
      },
    });
    // Deactivated: signed out of the native apps and no more pushes.
    if (data.active === false) {
      await revokeGuardMobileAccess(guard.id);
      // HR: deactivating starts offboarding (access revoked is ticked automatically).
      if (before.active) await startChecklist(guard, "OFFBOARDING").catch((err) => log.warn("hr.offboarding_start_failed", { err }));
    }
    if (data.active !== undefined && data.active !== before.active) await auditAdmin(auth, data.active ? "guard.reactivated" : "guard.deactivated", { targetType: "GUARD", targetId: guard.id, summary: `${data.active ? "Reactivated" : "Deactivated"} ${guard.firstName} ${guard.lastName}` });
    if (data.payRate !== undefined && String(data.payRate) !== String(before.payRate ?? "")) await auditAdmin(auth, "guard.pay_rate_changed", { targetType: "GUARD", targetId: guard.id, summary: `Changed the pay rate for ${guard.firstName} ${guard.lastName}`, meta: { from: before.payRate?.toString() ?? null, to: data.payRate?.toString() ?? null } });
    await adoptLegacyLicence(
      auth.companyId,
      guard.id,
      data.licenceNumber,
      data.licenceExpiry ? new Date(data.licenceExpiry) : undefined,
      auth.session.user.name || "Admin",
    );
    return NextResponse.json(guard);
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : "update failed";
    log.error("guards", { err: e });
    return jsonError("The change couldn't be saved. Try again, and contact support if it keeps happening.", 500);
  }
}

export async function DELETE(_req: Request, { params }: { params: { id: string } }) {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  const target = await ensureGuardInCompany(params.id, auth.companyId);
  if (!target) return jsonError("not found", 404);
  const who = `${target.firstName} ${target.lastName}`;
  try {
    const shiftCount = await prisma.shift.count({ where: { guardId: params.id } });
    if (shiftCount === 0) {
      // No history — safe to hard delete (also clean up any orphaned SmsLog rows).
      await prisma.smsLog.deleteMany({ where: { guardId: params.id } });
      await forgetGuard(auth.companyId, params.id);
      await prisma.guard.delete({ where: { id: params.id } });
      await auditAdmin(auth, "guard.deleted", { targetType: "GUARD", targetId: params.id, summary: `Deleted employee ${who} (no shift history)` });
      return NextResponse.json({ ok: true, hardDeleted: true });
    }
    // Has shift history — soft delete to preserve timesheets and audit trail.
    const deactivated = await prisma.guard.update({ where: { id: params.id }, data: { active: false } });
    await revokeGuardMobileAccess(params.id);
    if (target.active) await startChecklist(deactivated, "OFFBOARDING").catch((err) => log.warn("hr.offboarding_start_failed", { err }));
    await auditAdmin(auth, "guard.deactivated", { targetType: "GUARD", targetId: params.id, summary: `Deactivated ${who} (kept for ${shiftCount} shifts of history)` });
    return NextResponse.json({ ok: true, hardDeleted: false, shiftCount });
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : "delete failed";
    log.error("guards", { err: e });
    return jsonError("The change couldn't be saved. Try again, and contact support if it keeps happening.", 500);
  }
}
