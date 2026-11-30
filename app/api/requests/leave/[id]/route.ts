import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { jsonError, requireAdmin } from "@/lib/api";
import { actorName } from "@/lib/server/crud";
import { logChanges } from "@/lib/server/shift-history";
import { trySms } from "@/lib/server/ops";
import { shiftsInLeave } from "@/lib/server/self-service";
import { LEAVE_LABEL } from "@/lib/scheduling/self-service";

const schema = z.object({ action: z.enum(["approve", "decline"]), openShifts: z.boolean().optional() });
const ymd = (d: Date) => d.toISOString().slice(0, 10);
const au = (s: string) => s.split("-").reverse().join("/");

/**
 * Approve or decline a leave request. Approving with `openShifts: true` also
 * takes the employee off their shifts in that period (ones not yet started
 * or paid) and makes them open shifts; without it their shifts are left alone.
 */
export async function POST(req: Request, { params }: { params: { id: string } }) {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return jsonError("Choose approve or decline.", 400);
  const companyId = auth.companyId;
  const now = new Date();

  const leave = await prisma.leaveRequest.findFirst({ where: { id: params.id, companyId, status: "PENDING" } });
  if (!leave) return jsonError("This request has already been dealt with.", 409);
  const guard = await prisma.guard.findFirst({ where: { id: leave.guardId, companyId }, select: { id: true, firstName: true, lastName: true, phone: true } });
  const from = ymd(leave.startDate);
  const to = ymd(leave.endDate);
  const range = from === to ? au(from) : `${au(from)} to ${au(to)}`;
  const kind = (LEAVE_LABEL[leave.type] ?? "Leave").toLowerCase();
  const approve = parsed.data.action === "approve";

  const r = await prisma.leaveRequest.updateMany({
    where: { id: leave.id, status: "PENDING" },
    data: { status: approve ? "APPROVED" : "DECLINED", decidedAt: now, decidedBy: actorName(auth) },
  });
  if (!r.count) return jsonError("This request has already been dealt with.", 409);

  let opened = 0;
  if (approve && parsed.data.openShifts) {
    const shifts = (await shiftsInLeave(companyId, leave.guardId, from, to)).filter((s) => !s.clockInAt && !s.payRunId && s.startAt > now && s.status !== "WORKED");
    if (shifts.length) {
      const done = await prisma.shift.updateMany({
        where: { id: { in: shifts.map((s) => s.id) }, guardId: leave.guardId, clockInAt: null, payRunId: null },
        data: { guardId: null, claimedAt: null, status: "PENDING", confirmedAt: null, rejectedAt: null, rejectionReason: null, publishedAt: null },
      });
      opened = done.count;
      const who = guard ? `${guard.firstName} ${guard.lastName}` : "employee";
      await logChanges(companyId, actorName(auth), shifts.map((s) => ({
        shiftId: s.id, rosterId: s.rosterId, action: "UNASSIGN",
        summary: `Made an open shift: ${who} is on approved leave`,
        before: { guardId: leave.guardId }, after: { guardId: null },
      })));
    }
  }

  if (guard) {
    await trySms(
      guard.phone,
      approve
        ? `Your ${kind} for ${range} is approved.${opened ? ` You've been taken off ${opened} shift${opened === 1 ? "" : "s"} in that time.` : ""}`
        : `Your ${kind} request for ${range} wasn't approved. Talk to the office if you have questions.`,
      guard.id,
    );
  }
  return NextResponse.json({ ok: true, opened });
}
