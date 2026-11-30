import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { jsonError, requireGuard } from "@/lib/api";
import { logChanges } from "@/lib/server/shift-history";
import { fmtInTz } from "@/lib/date";
import { guardShiftInclude, serialiseGuardShift } from "@/lib/server/guard-app";

const MAX_SHIFT_MS = 24 * 3_600_000;
/** Proposed times must be within this long of the rostered shift. */
const MAX_DRIFT_MS = 12 * 3_600_000;

const schema = z.object({
  shiftId: z.string().min(1).max(64),
  proposedStart: z.string().datetime({ offset: true }),
  proposedEnd: z.string().datetime({ offset: true }),
  proposedBreakMins: z.number().int().min(0).max(600),
  reason: z.string().trim().min(3, "Say briefly why the times need fixing.").max(500),
});

/** The guard's own adjustment requests, newest first. */
export async function GET() {
  const auth = await requireGuard();
  if ("error" in auth) return auth.error;
  const rows = await prisma.adjustmentRequest.findMany({
    where: { guardId: auth.guardId, companyId: auth.companyId },
    orderBy: { createdAt: "desc" },
    take: 50,
    include: { shift: { select: { id: true, startAt: true, endAt: true, site: { select: { name: true } } } } },
  });
  return NextResponse.json({
    requests: rows.map((r) => ({
      id: r.id, status: r.status, reason: r.reason, createdAt: r.createdAt,
      proposedStart: r.proposedStart, proposedEnd: r.proposedEnd, proposedBreakMins: r.proposedBreakMins,
      decidedAt: r.decidedAt, decisionNote: r.decisionNote,
      shift: { id: r.shift.id, startAt: r.shift.startAt, endAt: r.shift.endAt, siteName: r.shift.site.name },
    })),
  });
}

/** Ask for a past shift's times to be corrected. A manager approves it in the console. */
export async function POST(req: Request) {
  const auth = await requireGuard();
  if ("error" in auth) return auth.error;
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    return jsonError(first?.path[0] === "reason" ? first.message : "Check the times and break you entered.", 400, parsed.error.flatten());
  }
  const { shiftId, reason, proposedBreakMins } = parsed.data;
  const start = new Date(parsed.data.proposedStart);
  const end = new Date(parsed.data.proposedEnd);

  const shift = await prisma.shift.findFirst({
    where: { id: shiftId, guardId: auth.guardId, publishedAt: { not: null }, site: { companyId: auth.companyId } },
    include: guardShiftInclude,
  });
  if (!shift) return jsonError("Shift not found", 404);
  const now = new Date();
  const state = serialiseGuardShift(shift, now);
  if (!state.canRequestAdjustment) {
    if (state.adjustment?.status === "PENDING") return jsonError("You've already asked for this shift to be fixed. The office will look at it.", 409);
    if (shift.payRunId) return jsonError("This shift has already been paid. Contact the office to correct it.", 409);
    if (state.onShift) return jsonError("Clock out first, then ask for the times to be fixed.", 409);
    return jsonError("Times can only be fixed for shifts you've worked in the last five weeks.", 409);
  }
  if (end <= start) return jsonError("The finish time must be after the start time.", 400);
  if (end.getTime() - start.getTime() > MAX_SHIFT_MS) return jsonError("A shift can't be longer than 24 hours.", 400);
  if (proposedBreakMins * 60_000 >= end.getTime() - start.getTime()) return jsonError("The break is longer than the shift.", 400);
  if (Math.abs(start.getTime() - shift.startAt.getTime()) > MAX_DRIFT_MS || Math.abs(end.getTime() - shift.endAt.getTime()) > MAX_DRIFT_MS) {
    return jsonError("Those times are too far from the rostered shift. Contact the office.", 400);
  }
  if (end > now) return jsonError("The finish time can't be in the future.", 400);

  // A second tap racing the first: the pending check above can't see it.
  const created = await prisma.$transaction(async (tx) => {
    const pending = await tx.adjustmentRequest.count({ where: { shiftId: shift.id, status: "PENDING" } });
    if (pending) return null;
    return tx.adjustmentRequest.create({
      data: { companyId: auth.companyId, shiftId: shift.id, guardId: auth.guardId, proposedStart: start, proposedEnd: end, proposedBreakMins, reason },
    });
  });
  if (!created) return jsonError("You've already asked for this shift to be fixed. The office will look at it.", 409);

  const guard = await prisma.guard.findUnique({ where: { id: auth.guardId }, select: { firstName: true, lastName: true } });
  const name = guard ? `${guard.firstName} ${guard.lastName}` : "Staff member";
  await logChanges(auth.companyId, `${name} (staff app)`, [{
    shiftId: shift.id, rosterId: shift.rosterId, action: "ADJUSTMENT_REQUEST",
    summary: `${name} asked to change their times to ${fmtInTz(start, "EEE d MMM HH:mm")} – ${fmtInTz(end, "HH:mm")}, ${proposedBreakMins} min break`,
    before: { workedStart: shift.workedStart, workedEnd: shift.workedEnd, breakMins: shift.breakMins },
    after: { adjustmentId: created.id, proposedStart: start, proposedEnd: end, proposedBreakMins },
  }]);
  return NextResponse.json({ id: created.id, status: created.status }, { status: 201 });
}
