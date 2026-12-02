// Server side of employee self-service: who can take an open shift, claiming
// and filling it safely, and the counts the admin console shows.

import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { checkShifts } from "@/lib/server/conflicts";
import { getPaySettings } from "@/lib/server/payroll";
import { startOfWeekMon, endOfWeekSun } from "@/lib/date";
import { paidHours, rankCandidates, roundHours, shiftTouchesDates } from "@/lib/scheduling/self-service";
import type { Conflict } from "@/lib/scheduling/conflicts";

const DAY = 86_400_000;
export const OPEN_SHIFT_WINDOW_DAYS = 14;

export async function openShiftApprovalOn(companyId: string): Promise<boolean> {
  const row = await prisma.setting.findUnique({ where: { companyId_key: { companyId, key: "open_shift_approval" } } });
  return row?.value === "true";
}

export async function guardName(guardId: string): Promise<string> {
  const g = await prisma.guard.findUnique({ where: { id: guardId }, select: { firstName: true, lastName: true } });
  return g ? `${g.firstName} ${g.lastName}` : "An employee";
}

const blockText = (c: Conflict[]) => c.filter((x) => x.severity === "block").map((x) => x.message).join(" ");
const warnList = (c: Conflict[]) => c.filter((x) => x.severity === "warn").map((x) => x.message);

/**
 * Open shifts an employee may see: in their company, unassigned, not
 * cancelled, starting within the window, and either on a published schedule
 * or offered to them directly. Draft schedules stay private.
 */
export function visibleOpenShiftWhere(companyId: string, guardId: string, now: Date): Prisma.ShiftWhereInput {
  return {
    companyId,
    guardId: null,
    claimedAt: null,
    status: { not: "CANCELLED" },
    startAt: { gt: now, lte: new Date(now.getTime() + OPEN_SHIFT_WINDOW_DAYS * DAY) },
    OR: [
      { roster: { status: "PUBLISHED" } },
      { publishedAt: { not: null } },
      { offers: { some: { guardId, status: "OFFERED" } } },
    ],
    // A manager already said no to this person for this shift.
    NOT: { offers: { some: { guardId, status: "DECLINED" } } },
  };
}

/** Open shifts this employee could take (no blocking conflicts), with warnings. */
export async function openShiftsForGuard(companyId: string, guardId: string, now = new Date()) {
  const shifts = await prisma.shift.findMany({
    where: visibleOpenShiftWhere(companyId, guardId, now),
    orderBy: { startAt: "asc" },
    take: 100,
    include: {
      site: { select: { name: true, address: true } },
      offers: { where: { guardId }, select: { status: true } },
    },
  });
  const results = await checkShifts(
    companyId,
    shifts.map((s) => ({ id: s.id, guardId, siteId: s.siteId, start: s.startAt, end: s.endAt, breakMins: s.breakMins })),
    { independent: true },
  );
  return shifts
    .map((s, i) => ({ s, c: results[i] }))
    .filter(({ c }) => !c.some((x) => x.severity === "block"))
    .map(({ s, c }) => ({
      id: s.id,
      startAt: s.startAt,
      endAt: s.endAt,
      role: s.role,
      notes: s.notes,
      site: s.site,
      hours: roundHours(paidHours({ start: s.startAt, end: s.endAt, breakMins: s.breakMins })),
      warnings: warnList(c),
      requested: s.offers[0]?.status === "CLAIMED",
      offered: s.offers[0]?.status === "OFFERED",
    }));
}

/**
 * Give an open shift to someone, race-safe: a single conditional update that
 * only succeeds while the shift is still unassigned and unclaimed. Returns
 * false if someone else got there first.
 */
export async function fillOpenShift(shiftId: string, guardId: string, now = new Date()): Promise<boolean> {
  const r = await prisma.shift.updateMany({
    where: { id: shiftId, guardId: null, claimedAt: null },
    data: { guardId, claimedAt: now, status: "CONFIRMED", confirmedAt: now, publishedAt: now, rejectedAt: null, rejectionReason: null },
  });
  return r.count === 1;
}

/** After a shift is filled, close every other outstanding offer or claim on it. */
export async function closeOtherOffers(shiftId: string, winnerGuardId: string) {
  await prisma.shiftOffer.updateMany({
    where: { shiftId, guardId: { not: winnerGuardId }, status: { in: ["OFFERED", "CLAIMED"] } },
    data: { status: "EXPIRED", respondedAt: new Date() },
  });
}

export interface Candidate {
  guardId: string;
  name: string;
  phone: string;
  warnings: string[];
  weekHours: number;
  siteShifts: number;
}

/**
 * Everyone who could work this shift, best first, and everyone who can't with
 * the reason. Only active employees of the company are considered.
 */
export async function shiftCandidates(
  companyId: string,
  shift: { id: string; siteId: string; startAt: Date; endAt: Date; breakMins: number },
  opts: { guardIds?: string[]; exclude?: string[] } = {},
  now = new Date(),
): Promise<{ eligible: Candidate[]; ineligible: { guardId: string; name: string; reason: string }[] }> {
  const guards = await prisma.guard.findMany({
    where: {
      companyId,
      active: true,
      ...(opts.guardIds ? { id: { in: opts.guardIds } } : {}),
      ...(opts.exclude?.length ? { NOT: { id: { in: opts.exclude } } } : {}),
    },
    select: { id: true, firstName: true, lastName: true, phone: true },
    orderBy: [{ firstName: "asc" }, { lastName: "asc" }],
  });
  if (!guards.length) return { eligible: [], ineligible: [] };
  const ids = guards.map((g) => g.id);
  const { tz } = await getPaySettings(companyId);
  const ws = startOfWeekMon(shift.startAt, tz);
  const we = endOfWeekSun(shift.startAt, tz);
  const [results, week, history] = await Promise.all([
    checkShifts(companyId, guards.map((g) => ({ id: shift.id, guardId: g.id, siteId: shift.siteId, start: shift.startAt, end: shift.endAt, breakMins: shift.breakMins })), { independent: true }),
    prisma.shift.findMany({
      where: { companyId, guardId: { in: ids }, id: { not: shift.id }, status: { notIn: ["CANCELLED", "REJECTED"] }, startAt: { gte: ws, lte: we } },
      select: { guardId: true, startAt: true, endAt: true, breakMins: true },
    }),
    prisma.shift.groupBy({
      by: ["guardId"],
      where: { companyId, siteId: shift.siteId, guardId: { in: ids }, status: { notIn: ["CANCELLED", "REJECTED"] }, startAt: { gte: new Date(now.getTime() - 60 * DAY), lte: now } },
      _count: { _all: true },
    }),
  ]);
  const hours = new Map<string, number>();
  for (const s of week) hours.set(s.guardId as string, (hours.get(s.guardId as string) ?? 0) + paidHours({ start: s.startAt, end: s.endAt, breakMins: s.breakMins }));
  const site = new Map(history.map((h) => [h.guardId as string, h._count._all]));

  const eligible: Candidate[] = [];
  const ineligible: { guardId: string; name: string; reason: string }[] = [];
  guards.forEach((g, i) => {
    const name = `${g.firstName} ${g.lastName}`;
    const c = results[i];
    if (c.some((x) => x.severity === "block")) ineligible.push({ guardId: g.id, name, reason: blockText(c) });
    else eligible.push({ guardId: g.id, name, phone: g.phone, warnings: warnList(c), weekHours: roundHours(hours.get(g.id) ?? 0), siteShifts: site.get(g.id) ?? 0 });
  });
  return { eligible: rankCandidates(eligible), ineligible };
}

/** An employee's rostered shifts on the days of a leave request (local dates, inclusive). */
export async function shiftsInLeave(companyId: string, guardId: string, from: string, to: string) {
  const { tz } = await getPaySettings(companyId);
  const rows = await prisma.shift.findMany({
    where: {
      companyId,
      guardId,
      status: { notIn: ["CANCELLED", "REJECTED"] },
      startAt: { gte: new Date(Date.parse(`${from}T00:00:00Z`) - 2 * DAY), lte: new Date(Date.parse(`${to}T00:00:00Z`) + 2 * DAY) },
    },
    orderBy: { startAt: "asc" },
    select: { id: true, rosterId: true, startAt: true, endAt: true, status: true, clockInAt: true, payRunId: true, site: { select: { name: true } } },
  });
  return rows.filter((s) => shiftTouchesDates({ start: s.startAt, end: s.endAt }, from, to, tz));
}

/** Requests waiting on a manager: open-shift claims, swaps a colleague accepted, and leave. */
export async function requestsPendingCount(companyId: string): Promise<number> {
  const now = new Date();
  const [claims, swaps, leave, adjustments, cover, clientQueries] = await Promise.all([
    prisma.shiftOffer.count({ where: { companyId, status: "CLAIMED", needsApproval: true, shift: { guardId: null } } }),
    prisma.shiftSwap.count({ where: { companyId, status: "ACCEPTED" } }),
    prisma.leaveRequest.count({ where: { companyId, status: "PENDING" } }),
    prisma.adjustmentRequest.count({ where: { companyId, status: "PENDING" } }),
    prisma.shift.count({ where: { companyId, startAt: { gt: now, lte: new Date(now.getTime() + 30 * DAY) }, status: { not: "CANCELLED" }, OR: [{ status: "REJECTED", guardId: { not: null } }, { guardId: null, claimedAt: null, coverRequestedAt: { not: null } }] } }),
    // Clients asking for the hours on a worked shift to be adjusted (client portal).
    prisma.clientHoursQuery.count({ where: { companyId, status: "OPEN" } }),
  ]);
  return claims + swaps + leave + adjustments + cover + clientQueries;
}
