import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { jsonError, requireAdmin } from "@/lib/api";
import { shiftUpdateSchema } from "@/lib/validators";
import { conflictGate } from "@/lib/server/conflicts";
import { logChanges } from "@/lib/server/shift-history";
import { actorName } from "@/lib/server/crud";
import { emitShiftDeleted, emitShifts } from "@/lib/server/platform-events";

async function ensureShiftInCompany(id: string, companyId: string) {
  return prisma.shift.findFirst({
    where: { id, roster: { companyId } },
  });
}

export async function PATCH(req: Request, { params }: { params: { id: string } }) {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  const cur = await ensureShiftInCompany(params.id, auth.companyId);
  if (!cur) return jsonError("not found", 404);
  if (cur.payRunId || cur.invoiceId) return jsonError(`This shift has been ${cur.payRunId ? "paid" : "invoiced"} and can't be changed. Correct it with a pay run adjustment or a credit instead.`, 409);
  const body = await req.json().catch(() => null);
  const parsed = shiftUpdateSchema.safeParse(body);
  if (!parsed.success) return jsonError("validation", 400, parsed.error.flatten());
  const data = parsed.data;

  if (data.guardId) {
    const guardOk = await prisma.guard.findFirst({ where: { id: data.guardId, companyId: auth.companyId } });
    if (!guardOk) return jsonError("guard not in this company", 400);
  }
  if (data.siteId) {
    const siteOk = await prisma.site.findFirst({ where: { id: data.siteId, companyId: auth.companyId } });
    if (!siteOk) return jsonError("site not in this company", 400);
  }

  const start = data.startAt ? new Date(data.startAt) : cur.startAt;
  const end = data.endAt ? new Date(data.endAt) : cur.endAt;
  if (end <= start) return jsonError("The finish time must be after the start time.", 400);
  // A different guard hasn't seen or accepted this shift: reset it to awaiting
  // confirmation so it's sent to them on the next publish.
  const reassigned = data.guardId !== undefined && data.guardId !== cur.guardId;
  let finalGuard = data.guardId !== undefined ? data.guardId ?? null : cur.guardId;
  // Allocating to a subcontractor: they fill it with one of their own people,
  // so anyone else assigned is taken off.
  let subName: string | null = null;
  if (data.subcontractorId) {
    const subco = await prisma.subcontractor.findFirst({ where: { id: data.subcontractorId, companyId: auth.companyId } });
    if (!subco) return jsonError("subcontractor not in this company", 400);
    subName = subco.name;
    if (finalGuard) {
      const own = await prisma.guard.findFirst({ where: { id: finalGuard, subcontractorId: subco.id } });
      if (!own) finalGuard = null;
    }
  }
  const finalSite = data.siteId ?? cur.siteId;
  const gate = await conflictGate(auth.companyId, [{ id: cur.id, guardId: finalGuard, siteId: finalSite, start, end, breakMins: cur.breakMins }], data.complianceOverride ?? null);
  if (gate.error) return jsonError(gate.needsOverride ? `${gate.error} Add an override reason to roster anyway.` : gate.error, 409, { conflicts: gate.results.flat() });

  const shift = await prisma.shift.update({
    where: { id: params.id },
    data: {
      ...(finalGuard !== cur.guardId ? { status: "PENDING", publishedAt: null, confirmedAt: null, rejectedAt: null, rejectionReason: null, claimedAt: null } : {}),
      guardId: data.subcontractorId !== undefined || data.guardId !== undefined ? finalGuard : undefined,
      subcontractorId: data.subcontractorId === undefined ? undefined : data.subcontractorId,
      siteId: data.siteId,
      ...(gate.licenceOverridden ? { notes: `${data.notes ?? cur.notes ?? ""}\n[Licence override by ${actorName(auth)}: ${data.complianceOverride}]`.trim() } : {}),
      startAt: data.startAt ? new Date(data.startAt) : undefined,
      endAt: data.endAt ? new Date(data.endAt) : undefined,
      role: data.role,
      notes: data.notes,
      status: finalGuard !== cur.guardId ? undefined : data.status,
      workedStart: data.workedStart ? new Date(data.workedStart) : undefined,
      workedEnd: data.workedEnd ? new Date(data.workedEnd) : undefined,
    },
  });
  const moved = shift.startAt.getTime() !== cur.startAt.getTime() || shift.endAt.getTime() !== cur.endAt.getTime() || shift.siteId !== cur.siteId;
  await logChanges(auth.companyId, actorName(auth), [{
    shiftId: shift.id, rosterId: shift.rosterId,
    action: subName ? "ASSIGN" : reassigned ? (finalGuard ? "ASSIGN" : "UNASSIGN") : moved ? "MOVE" : "EDIT",
    summary: subName ? `Allocated to ${subName}` : data.subcontractorId === null && cur.subcontractorId ? "Allocation to subcontractor removed" : reassigned ? (finalGuard ? "Assigned to a different employee" : "Made an open shift") : moved ? "Times or location changed" : "Details changed",
    before: { guardId: cur.guardId, siteId: cur.siteId, start: cur.startAt, end: cur.endAt },
    after: { guardId: shift.guardId, siteId: shift.siteId, start: shift.startAt, end: shift.endAt },
  }]);
  await emitShifts(auth.companyId, "shift.updated", [shift.id]);
  return NextResponse.json({ ...shift, warnings: gate.warnings });
}

export async function DELETE(_req: Request, { params }: { params: { id: string } }) {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  const cur = await ensureShiftInCompany(params.id, auth.companyId);
  if (!cur) return jsonError("not found", 404);
  if (cur.payRunId || cur.invoiceId || cur.clockInAt || cur.tsStatus === "APPROVED") return jsonError("This shift has been worked, so it's kept for the timesheet and pay records. Cancel it instead if it shouldn't count.", 409);
  await prisma.shift.delete({ where: { id: params.id } });
  await logChanges(auth.companyId, actorName(auth), [{ rosterId: cur.rosterId, action: "DELETE", summary: "Shift deleted", before: { guardId: cur.guardId, siteId: cur.siteId, start: cur.startAt, end: cur.endAt } }]);
  await emitShiftDeleted(auth.companyId, cur);
  return NextResponse.json({ ok: true });
}
