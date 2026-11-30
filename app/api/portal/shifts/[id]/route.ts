import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { jsonError, requireSubcontractor } from "@/lib/api";
import { conflictGate } from "@/lib/server/conflicts";
import { logChanges } from "@/lib/server/shift-history";

const schema = z.object({ guardId: z.string().min(1).nullable() });

/** Assign one of the subcontractor's own employees to a shift allocated to them (or clear it). */
export async function PATCH(req: Request, { params }: { params: { id: string } }) {
  const auth = await requireSubcontractor();
  if ("error" in auth) return auth.error;
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return jsonError("Choose an employee", 400);
  const shift = await prisma.shift.findFirst({ where: { id: params.id, companyId: auth.companyId, subcontractorId: auth.subcontractorId } });
  if (!shift) return jsonError("not found", 404);
  if (shift.clockInAt || shift.payRunId || shift.tsStatus === "APPROVED") return jsonError("This shift has been worked, so it can't be reassigned.", 409);
  if (shift.startAt < new Date()) return jsonError("This shift has already started. Contact the roster manager to change it.", 409);
  const guardId = parsed.data.guardId;
  if (guardId) {
    const g = await prisma.guard.findFirst({ where: { id: guardId, companyId: auth.companyId, subcontractorId: auth.subcontractorId, active: true } });
    if (!g) return jsonError("You can only assign your own employees.", 403);
    const gate = await conflictGate(auth.companyId, [{ id: shift.id, guardId, siteId: shift.siteId, start: shift.startAt, end: shift.endAt, breakMins: shift.breakMins }]);
    if (gate.error) return jsonError(gate.error, 409);
    await prisma.shift.update({ where: { id: shift.id }, data: { guardId, status: "PENDING", publishedAt: null, confirmedAt: null, rejectedAt: null, rejectionReason: null } });
    await logChanges(auth.companyId, `${auth.name} (subcontractor)`, [{ shiftId: shift.id, rosterId: shift.rosterId, action: "ASSIGN", summary: `Subcontractor assigned ${g.firstName} ${g.lastName}`, before: { guardId: shift.guardId }, after: { guardId } }]);
    return NextResponse.json({ ok: true, warnings: gate.warnings });
  }
  if (shift.guardId) {
    const own = await prisma.guard.findFirst({ where: { id: shift.guardId, subcontractorId: auth.subcontractorId } });
    if (!own) return jsonError("This shift is filled by someone else.", 409);
  }
  await prisma.shift.update({ where: { id: shift.id }, data: { guardId: null, status: "PENDING", publishedAt: null, confirmedAt: null, claimedAt: null } });
  await logChanges(auth.companyId, `${auth.name} (subcontractor)`, [{ shiftId: shift.id, rosterId: shift.rosterId, action: "UNASSIGN", summary: "Subcontractor removed their employee", before: { guardId: shift.guardId }, after: { guardId: null } }]);
  return NextResponse.json({ ok: true, warnings: [] });
}
