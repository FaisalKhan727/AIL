import { NextResponse } from "next/server";
import { todayIn } from "@/lib/date";
import { jsonError, requireAdmin } from "@/lib/api";
import { periodFor } from "@/lib/payroll";
import { Prisma } from "@prisma/client";
import { actualTimes, getPaySettings, loadTimesheetRows, periodBounds, priorShiftEnds, serialiseTimesheet } from "@/lib/server/payroll";
import { sqlTime } from "@/lib/server/shift-rows";
import { withLogging } from "@/lib/log";
import { prisma } from "@/lib/prisma";

// Timesheets for one pay period: every assigned shift in the period that has
// started, with worked times, flags and approval state.
async function get(req: Request) {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  const settings = await getPaySettings(auth.companyId);
  const sp = new URL(req.url).searchParams;
  const today = todayIn(settings.tz);
  const def = periodFor(today, settings.frequency, settings.anchor);
  const start = sp.get("start") ?? def.start;
  const end = sp.get("end") ?? def.end;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(start) || !/^\d{4}-\d{2}-\d{2}$/.test(end) || end < start) return jsonError("Invalid period", 400);
  const { from, to } = periodBounds(start, end, settings.tz);
  const now = new Date();

  // Every assigned, confirmed or worked shift in the period that has started.
  const until = to < now ? to : new Date(now.getTime() + 1);
  const shifts = await loadTimesheetRows(Prisma.sql`s."companyId" = ${auth.companyId} AND s."guardId" IS NOT NULL AND s.status IN ('CONFIRMED', 'WORKED') AND s."startAt" >= ${sqlTime(from)} AND s."startAt" < ${sqlTime(until)}`);
  // Time off before each shift, for the short-break check: the guard's
  // previous shift in this list, or the last one before the period.
  const firstStart = new Map<string, Date>();
  for (const s of shifts) if (s.guardId && !firstStart.has(s.guardId)) firstStart.set(s.guardId, actualTimes(s).start);
  const prior = await priorShiftEnds(Array.from(firstStart.keys()), firstStart);
  const lastEnd = new Map(prior);
  // The client's sign-off and open hours queries (client portal), by shift.
  const [approvals, queries] = await Promise.all([
    prisma.clientShiftApproval.findMany({ where: { companyId: auth.companyId, shift: { startAt: { gte: from, lt: until } } }, select: { shiftId: true, status: true, approvedByName: true, approvedAt: true } }),
    prisma.clientHoursQuery.findMany({ where: { companyId: auth.companyId, status: "OPEN", shift: { startAt: { gte: from, lt: until } } }, select: { shiftId: true } }),
  ]);
  const approvalBy = new Map(approvals.map((a) => [a.shiftId, a]));
  const queried = new Set(queries.map((q) => q.shiftId));
  const timesheets = shifts.map((s) => {
    const prevEnd = s.guardId ? lastEnd.get(s.guardId) ?? null : null;
    if (s.guardId) {
      const end = actualTimes(s).end;
      if (!prevEnd || end > prevEnd) lastEnd.set(s.guardId, end);
    }
    const a = approvalBy.get(s.id);
    return {
      ...serialiseTimesheet(s, now, { prevEnd, minBreakHours: settings.rules.minBreakHours }),
      clientApproval: a ? { status: a.status, by: a.approvedByName, at: a.approvedAt } : null,
      clientQueryOpen: queried.has(s.id),
    };
  });
  return NextResponse.json({
    period: { start, end },
    frequency: settings.frequency,
    allowances: settings.rules.allowances,
    minBreakHours: settings.rules.minBreakHours,
    timesheets,
  });
}

// Request id on the response and in the logs; unexpected errors logged and reported (lib/log.ts).
export const GET = withLogging("/api/timesheets", get);
