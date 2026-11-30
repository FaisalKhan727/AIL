import { NextResponse } from "next/server";
import { todayIn } from "@/lib/date";
import { prisma } from "@/lib/prisma";
import { jsonError, requireAdmin } from "@/lib/api";
import { periodFor } from "@/lib/payroll";
import { actualTimes, getPaySettings, periodBounds, priorShiftEnds, serialiseTimesheet, timesheetInclude } from "@/lib/server/payroll";

// Timesheets for one pay period: every assigned shift in the period that has
// started, with worked times, flags and approval state.
export async function GET(req: Request) {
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

  const shifts = await prisma.shift.findMany({
    where: {
      roster: { companyId: auth.companyId },
      guardId: { not: null },
      status: { in: ["CONFIRMED", "WORKED"] },
      startAt: { gte: from, lt: to, lte: now },
    },
    include: timesheetInclude,
    orderBy: [{ startAt: "asc" }],
  });
  // Time off before each shift, for the short-break check: the guard's
  // previous shift in this list, or the last one before the period.
  const firstStart = new Map<string, Date>();
  for (const s of shifts) if (s.guardId && !firstStart.has(s.guardId)) firstStart.set(s.guardId, actualTimes(s).start);
  const prior = await priorShiftEnds(Array.from(firstStart.keys()), firstStart);
  const lastEnd = new Map(prior);
  const timesheets = shifts.map((s) => {
    const prevEnd = s.guardId ? lastEnd.get(s.guardId) ?? null : null;
    if (s.guardId) {
      const end = actualTimes(s).end;
      if (!prevEnd || end > prevEnd) lastEnd.set(s.guardId, end);
    }
    return serialiseTimesheet(s, now, { prevEnd, minBreakHours: settings.rules.minBreakHours });
  });
  return NextResponse.json({
    period: { start, end },
    frequency: settings.frequency,
    allowances: settings.rules.allowances,
    minBreakHours: settings.rules.minBreakHours,
    timesheets,
  });
}
