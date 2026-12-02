import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { jsonError, requireAdmin } from "@/lib/api";
import { actorName } from "@/lib/server/crud";
import { logChanges } from "@/lib/server/shift-history";
import { trySms } from "@/lib/server/ops";
import { getPaySettings } from "@/lib/server/payroll";
import { formatInTimeZone } from "date-fns-tz";
import { adminActor } from "@/lib/server/audit";
import { resetClientApproval } from "@/lib/server/client-timesheets";

const schema = z.object({ action: z.enum(["approve", "decline"]), note: z.string().trim().max(300).optional() });

/**
 * Approve or decline an employee's request to correct their times. Approving
 * writes the corrected worked times and break onto the timesheet; the clock-in
 * and clock-out records are never changed, so the original stays visible next
 * to the correction, and the change is kept in the shift history.
 */
export async function POST(req: Request, { params }: { params: { id: string } }) {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return jsonError("Choose approve or decline.", 400);
  const companyId = auth.companyId;
  const approve = parsed.data.action === "approve";

  const adj = await prisma.adjustmentRequest.findFirst({
    where: { id: params.id, companyId, status: "PENDING" },
    include: { shift: { select: { id: true, rosterId: true, startAt: true, endAt: true, workedStart: true, workedEnd: true, breakMins: true, clockInAt: true, clockOutAt: true, payRunId: true, invoiceId: true, tsStatus: true, site: { select: { name: true } } } } },
  });
  if (!adj) return jsonError("This request has already been dealt with.", 409);
  const s = adj.shift;
  if (approve && (s.payRunId || s.invoiceId)) return jsonError("This shift has already been paid or invoiced, so its times can't change. Decline the request and correct it in the next pay run.", 409);

  const next = {
    workedStart: adj.proposedStart ?? s.workedStart ?? s.clockInAt ?? s.startAt,
    workedEnd: adj.proposedEnd ?? s.workedEnd ?? s.clockOutAt ?? s.endAt,
    breakMins: adj.proposedBreakMins ?? s.breakMins,
  };
  if (approve && next.workedEnd <= next.workedStart) return jsonError("The corrected finish is before the start.", 400);

  const now = new Date();
  const r = await prisma.$transaction(async (tx) => {
    const u = await tx.adjustmentRequest.updateMany({
      where: { id: adj.id, status: "PENDING" },
      data: { status: approve ? "APPROVED" : "DECLINED", decidedAt: now, decidedBy: actorName(auth), decisionNote: parsed.data.note || null },
    });
    if (!u.count) return 0;
    if (approve) {
      const w = await tx.shift.updateMany({ where: { id: s.id, payRunId: null, invoiceId: null }, data: { ...next, tsStatus: "PENDING" } });
      if (!w.count) throw new Error("PAID");
    }
    return 1;
  }).catch((e) => (e instanceof Error && e.message === "PAID" ? -1 : Promise.reject(e)));
  if (r === 0) return jsonError("This request has already been dealt with.", 409);
  if (r === -1) return jsonError("This shift was paid or invoiced a moment ago, so its times can't change.", 409);

  const { tz } = await getPaySettings(companyId);
  const hm = (d: Date) => formatInTimeZone(d, tz, "HH:mm");
  if (approve) {
    await logChanges(companyId, actorName(auth), [{
      action: "timesheet.adjust",
      shiftId: s.id,
      rosterId: s.rosterId,
      summary: `Times corrected at the employee's request: ${hm(next.workedStart)}–${hm(next.workedEnd)}, ${next.breakMins} min break (“${adj.reason}”)`,
      before: { workedStart: s.workedStart, workedEnd: s.workedEnd, breakMins: s.breakMins, clockInAt: s.clockInAt, clockOutAt: s.clockOutAt, tsStatus: s.tsStatus },
      after: { ...next, tsStatus: "PENDING", requestId: adj.id },
    }]);
    await resetClientApproval(companyId, [s.id], adminActor(auth), "the employee's time correction was approved");
  }
  const guard = await prisma.guard.findFirst({ where: { id: adj.guardId, companyId }, select: { id: true, firstName: true, phone: true } });
  if (guard) {
    const day = formatInTimeZone(s.startAt, tz, "EEE d MMM");
    await trySms(guard.phone, approve
      ? `Hi ${guard.firstName}, your time correction for ${s.site.name} on ${day} was approved: ${hm(next.workedStart)}–${hm(next.workedEnd)}.`
      : `Hi ${guard.firstName}, your time correction for ${s.site.name} on ${day} was declined.${parsed.data.note ? ` ${parsed.data.note}` : ""}`, guard.id);
  }
  return NextResponse.json({ ok: true });
}
