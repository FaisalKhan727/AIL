import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireAdmin } from "@/lib/api";
import { checkShifts } from "@/lib/server/conflicts";
import { shiftsInLeave } from "@/lib/server/self-service";
import { daysInclusive } from "@/lib/scheduling/self-service";
import type { Conflict } from "@/lib/scheduling/conflicts";

const ymd = (d: Date) => d.toISOString().slice(0, 10);
const shiftSelect = { id: true, siteId: true, startAt: true, endAt: true, breakMins: true, guardId: true, site: { select: { name: true } } } as const;
const conflictsOut = (c: Conflict[] | undefined) => (c ?? []).map((x) => ({ severity: x.severity, message: x.message }));

// Everything employees have asked for that a manager has to decide:
// open-shift claims (when approval is on), swaps, and leave.
export async function GET() {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  const companyId = auth.companyId;
  const now = new Date();

  const [claims, swaps, leave, adjustments] = await Promise.all([
    prisma.shiftOffer.findMany({
      where: { companyId, status: "CLAIMED", needsApproval: true, shift: { guardId: null, status: { not: "CANCELLED" } } },
      orderBy: { respondedAt: "asc" },
      include: { shift: { select: shiftSelect } },
    }),
    prisma.shiftSwap.findMany({
      where: { companyId, status: { in: ["REQUESTED", "ACCEPTED"] }, shift: { startAt: { gt: now } } },
      orderBy: { createdAt: "asc" },
      include: { shift: { select: shiftSelect } },
    }),
    prisma.leaveRequest.findMany({ where: { companyId, status: "PENDING" }, orderBy: { startDate: "asc" } }),
    prisma.adjustmentRequest.findMany({
      where: { companyId, status: "PENDING" },
      orderBy: { createdAt: "asc" },
      include: { shift: { select: { id: true, startAt: true, endAt: true, clockInAt: true, clockOutAt: true, clockInMethod: true, workedStart: true, workedEnd: true, breakMins: true, payRunId: true, invoiceId: true, site: { select: { name: true } } } } },
    }),
  ]);

  const guardIds = Array.from(new Set([...claims.map((c) => c.guardId), ...swaps.flatMap((s) => [s.fromGuardId, s.toGuardId]), ...leave.map((l) => l.guardId), ...adjustments.map((a) => a.guardId)].filter((x): x is string => Boolean(x))));
  const guards = await prisma.guard.findMany({ where: { companyId, id: { in: guardIds } }, select: { id: true, firstName: true, lastName: true } });
  const nameOf = new Map(guards.map((g) => [g.id, `${g.firstName} ${g.lastName}`]));
  const name = (id: string | null) => (id ? nameOf.get(id) ?? "Unknown employee" : null);

  const placed = [
    ...claims.map((c) => ({ id: c.shift.id, guardId: c.guardId, siteId: c.shift.siteId, start: c.shift.startAt, end: c.shift.endAt, breakMins: c.shift.breakMins })),
    ...swaps.filter((s) => s.toGuardId).map((s) => ({ id: s.shift.id, guardId: s.toGuardId, siteId: s.shift.siteId, start: s.shift.startAt, end: s.shift.endAt, breakMins: s.shift.breakMins })),
  ];
  const results = await checkShifts(companyId, placed, { independent: true });
  const claimChecks = results.slice(0, claims.length);
  const swapChecks = new Map(swaps.filter((s) => s.toGuardId).map((s, i) => [s.id, results[claims.length + i]]));
  const leaveShifts = await Promise.all(leave.map((l) => shiftsInLeave(companyId, l.guardId, ymd(l.startDate), ymd(l.endDate))));

  const shiftOut = (s: (typeof claims)[number]["shift"]) => ({ id: s.id, startAt: s.startAt, endAt: s.endAt, site: s.site });
  return NextResponse.json({
    claims: claims.map((c, i) => ({
      id: c.id, guardId: c.guardId, guardName: name(c.guardId), requestedAt: c.respondedAt ?? c.createdAt,
      shift: shiftOut(c.shift), conflicts: conflictsOut(claimChecks[i]),
    })),
    swaps: swaps.map((s) => ({
      id: s.id, status: s.status, reason: s.reason, createdAt: s.createdAt, acceptedAt: s.acceptedAt,
      fromGuardId: s.fromGuardId, fromName: name(s.fromGuardId), toGuardId: s.toGuardId, toName: name(s.toGuardId),
      stillAssigned: s.shift.guardId === s.fromGuardId,
      shift: shiftOut(s.shift), conflicts: conflictsOut(swapChecks.get(s.id)),
    })),
    adjustments: adjustments.map((a) => ({
      id: a.id, guardId: a.guardId, guardName: name(a.guardId), reason: a.reason, createdAt: a.createdAt,
      proposedStart: a.proposedStart, proposedEnd: a.proposedEnd, proposedBreakMins: a.proposedBreakMins,
      locked: Boolean(a.shift.payRunId || a.shift.invoiceId),
      shift: { id: a.shift.id, startAt: a.shift.startAt, endAt: a.shift.endAt, site: a.shift.site, clockInAt: a.shift.clockInAt, clockOutAt: a.shift.clockOutAt, clockInMethod: a.shift.clockInMethod, workedStart: a.shift.workedStart, workedEnd: a.shift.workedEnd, breakMins: a.shift.breakMins },
    })),
    leave: leave.map((l, i) => ({
      id: l.id, guardId: l.guardId, guardName: name(l.guardId), type: l.type, note: l.note, createdAt: l.createdAt,
      startDate: ymd(l.startDate), endDate: ymd(l.endDate), days: daysInclusive(ymd(l.startDate), ymd(l.endDate)),
      shifts: leaveShifts[i].map((s) => ({ id: s.id, startAt: s.startAt, endAt: s.endAt, site: s.site, status: s.status, canOpen: !s.clockInAt && !s.payRunId && s.startAt > now && s.status !== "WORKED" })),
    })),
  });
}
