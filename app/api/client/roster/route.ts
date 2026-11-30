import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireClient } from "@/lib/api";
import { clientShiftStatus, guardLabel, NOT_DELIVERABLE, rosteredHours } from "@/lib/client-portal";
import { addDayKey, dayParam, guarded, localMidnight, portalScope, publishedShift, todayKey, verifiedGuards } from "@/lib/server/client-portal";

// Upcoming shifts at the client's locations (?from=yyyy-MM-dd&days=14, up to
// 62 days). Guards are named only when the company allows it.
export async function GET(req: Request) {
  const auth = await requireClient();
  if ("error" in auth) return auth.error;
  return guarded(async () => {
    const scope = await portalScope(auth);
    const sp = new URL(req.url).searchParams;
    const now = new Date();
    const from = dayParam(sp.get("from"), todayKey(scope.tz, now));
    const days = Math.min(62, Math.max(1, Number(sp.get("days")) || 14));
    const start = localMidnight(from, scope.tz);
    const end = localMidnight(addDayKey(from, days), scope.tz);
    const shifts = await prisma.shift.findMany({
      where: {
        roster: { companyId: auth.companyId },
        siteId: { in: scope.siteIds },
        status: { notIn: NOT_DELIVERABLE },
        startAt: { lt: end },
        endAt: { gt: start > now ? start : now },
        ...publishedShift,
      },
      select: { id: true, siteId: true, guardId: true, startAt: true, endAt: true, breakMins: true, role: true, status: true, clockInAt: true, clockOutAt: true, guard: { select: { firstName: true, lastName: true } } },
      orderBy: [{ startAt: "asc" }, { siteId: "asc" }],
      take: 2000,
    });
    const verified = await verifiedGuards(auth.companyId, Array.from(new Set(shifts.map((s) => s.guardId).filter((g): g is string => Boolean(g)))), now);
    const site = new Map(scope.sites.map((s) => [s.id, s]));
    return NextResponse.json({
      from,
      days,
      showNames: scope.showNames,
      shifts: shifts.map((s) => ({
        id: s.id,
        siteId: s.siteId,
        site: site.get(s.siteId)?.name ?? "",
        start: s.startAt,
        end: s.endAt,
        hours: rosteredHours(s),
        role: s.role,
        status: clientShiftStatus(s, now),
        guard: guardLabel(scope.showNames, s.guard),
        licenceVerified: Boolean(s.guardId && verified.has(s.guardId)),
      })),
    });
  });
}
