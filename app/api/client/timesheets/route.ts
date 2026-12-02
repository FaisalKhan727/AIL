import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { NOT_DELIVERABLE } from "@/lib/client-portal";
import { approvable, guardLabeller, lastWeekMonday, mondayOf, weekBounds } from "@/lib/client-timesheets";
import { dayParam, guarded, portalScope, requireClientSection } from "@/lib/server/client-portal";
import { clientShiftSelect, clientTimesheetSettings, portalTimesheetRow } from "@/lib/server/client-timesheets";

// Worked shifts at the client's locations for one week (Monday to Sunday in
// the security company's timezone; ?week=<any day of it>, default last week):
// rostered and actual times, hours, and the client's approval of each.
export async function GET(req: Request) {
  const auth = await requireClientSection("timesheets");
  if ("error" in auth) return auth.error;
  return guarded(async () => {
    const scope = await portalScope(auth);
    const now = new Date();
    const week = mondayOf(dayParam(new URL(req.url).searchParams.get("week"), lastWeekMonday(scope.tz, now)));
    const { from, to, sunday } = weekBounds(week, scope.tz);
    const [shifts, settings] = await Promise.all([
      prisma.shift.findMany({
        where: {
          companyId: auth.companyId,
          siteId: { in: scope.siteIds },
          guardId: { not: null },
          status: { notIn: [...NOT_DELIVERABLE, "NO_SHOW"] },
          startAt: { gte: from, lt: to },
          endAt: { lte: now },
        },
        select: clientShiftSelect,
        orderBy: [{ startAt: "asc" }, { id: "asc" }],
        take: 3000,
      }),
      clientTimesheetSettings(auth.companyId),
    ]);
    const site = new Map(scope.sites.map((s) => [s.id, s.name]));
    const label = guardLabeller(scope.showNames);
    const rows = shifts
      .filter((s) => approvable(s, now) || s.clientApproval || s.clientQueries.length)
      .map((s) => portalTimesheetRow(s, label(s.guardId, s.guard), site.get(s.siteId) ?? "", { now, tz: scope.tz, autoDays: settings.autoDays }));
    const count = (st: string) => rows.filter((r) => r.status === st).length;
    return NextResponse.json({
      week,
      sunday,
      autoApproveDays: settings.autoDays,
      rows,
      totals: {
        shifts: rows.length,
        hours: Math.round(rows.reduce((n, r) => n + r.hours, 0) * 100) / 100,
        pending: count("PENDING"),
        approved: count("APPROVED") + count("APPROVED_AUTO"),
        queried: count("QUERIED"),
        approvable: rows.filter((r) => r.canApprove).length,
      },
    });
  });
}
