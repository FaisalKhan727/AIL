import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireClient } from "@/lib/api";
import { deliveredHours, guardLabel, NOT_DELIVERABLE, rosteredHours, shiftActual, summariseBySite } from "@/lib/client-portal";
import { addDayKey, dayParam, guarded, localMidnight, portalScope, todayKey } from "@/lib/server/client-portal";

// Completed shifts at the client's locations between ?from and ?to (local
// dates, inclusive, up to 93 days): scheduled vs actual times and hours
// delivered against hours rostered. Actual times come from the approved
// timesheet, otherwise from the guard's clock-in and clock-out.
export async function GET(req: Request) {
  const auth = await requireClient();
  if ("error" in auth) return auth.error;
  return guarded(async () => {
    const scope = await portalScope(auth);
    const sp = new URL(req.url).searchParams;
    const now = new Date();
    const today = todayKey(scope.tz, now);
    let from = dayParam(sp.get("from"), addDayKey(today, -13));
    let to = dayParam(sp.get("to"), today);
    if (from > to) [from, to] = [to, from];
    if (Date.parse(to) - Date.parse(from) > 92 * 86_400_000) from = addDayKey(to, -92);
    const shifts = await prisma.shift.findMany({
      where: {
        roster: { companyId: auth.companyId },
        siteId: { in: scope.siteIds },
        status: { notIn: NOT_DELIVERABLE },
        startAt: { gte: localMidnight(from, scope.tz), lt: localMidnight(addDayKey(to, 1), scope.tz) },
        endAt: { lte: now },
      },
      select: {
        id: true, siteId: true, guardId: true, startAt: true, endAt: true, breakMins: true, role: true, status: true, tsStatus: true,
        clockInAt: true, clockOutAt: true, workedStart: true, workedEnd: true,
        guard: { select: { firstName: true, lastName: true } },
      },
      orderBy: [{ startAt: "asc" }, { siteId: "asc" }],
      take: 5000,
    });
    const site = new Map(scope.sites.map((s) => [s.id, s.name]));
    const rows = shifts.map((s) => {
      const a = shiftActual(s);
      return {
        id: s.id,
        siteId: s.siteId,
        siteName: site.get(s.siteId) ?? "",
        role: s.role,
        guard: guardLabel(scope.showNames, s.guard),
        scheduledStart: s.startAt,
        scheduledEnd: s.endAt,
        actualStart: a.start,
        actualEnd: a.end,
        source: a.source,
        breakMins: s.breakMins,
        rostered: rosteredHours(s),
        delivered: deliveredHours(s),
        noShow: s.status === "NO_SHOW" || (!s.clockInAt && s.tsStatus !== "APPROVED"),
      };
    });
    const bySite = summariseBySite(rows);
    const rostered = Math.round(bySite.reduce((n, s) => n + s.rostered, 0) * 100) / 100;
    const delivered = Math.round(bySite.reduce((n, s) => n + s.delivered, 0) * 100) / 100;
    return NextResponse.json({ from, to, rows, bySite, totals: { shifts: rows.length, rostered, delivered, pct: rostered > 0 ? Math.round((delivered / rostered) * 1000) / 10 : null } });
  });
}
