import { NextResponse } from "next/server";
import { formatInTimeZone } from "date-fns-tz";
import { prisma } from "@/lib/prisma";
import { NOT_DELIVERABLE, dayKeys } from "@/lib/client-portal";
import { guardLabeller, guardLicenceBadge } from "@/lib/client-timesheets";
import { addDayKey, guarded, localMidnight, portalScope, requireClientSection, todayKey } from "@/lib/server/client-portal";

const H = 3_600_000;

// Guards at the client's locations: on duty now (clocked in), rostered now,
// rostered later today and the number rostered each day for the next week,
// plus who is on duty now with their licence status. Counts and a name (only
// when the company shows names); never phone numbers or other personal data.
export async function GET() {
  const auth = await requireClientSection("guards");
  if ("error" in auth) return auth.error;
  return guarded(async () => {
    const scope = await portalScope(auth);
    const now = new Date();
    const t = now.getTime();
    const today = todayKey(scope.tz, now);
    const dayStart = localMidnight(today, scope.tz);
    const weekEnd = localMidnight(addDayKey(today, 7), scope.tz);
    const days = dayKeys(now, 7, scope.tz);
    const shifts = await prisma.shift.findMany({
      where: {
        companyId: auth.companyId,
        siteId: { in: scope.siteIds },
        status: { notIn: [...NOT_DELIVERABLE, "NO_SHOW"] },
        startAt: { lt: weekEnd },
        endAt: { gt: new Date(dayStart.getTime() - 16 * H) },
      },
      select: {
        id: true, siteId: true, guardId: true, startAt: true, endAt: true, clockInAt: true, clockOutAt: true, publishedAt: true, roster: { select: { status: true } },
        guard: { select: { firstName: true, lastName: true } },
      },
      orderBy: [{ clockInAt: "asc" }, { startAt: "asc" }],
    });
    const onDutyShifts = shifts.filter((s) => s.guardId && s.clockInAt && !s.clockOutAt && s.clockInAt.getTime() <= t && s.endAt.getTime() > t - 12 * H);
    const guardIds = Array.from(new Set(onDutyShifts.map((s) => s.guardId!)));
    const licences = guardIds.length
      ? await prisma.licence.findMany({ where: { companyId: auth.companyId, guardId: { in: guardIds } }, select: { guardId: true, type: true, expiryDate: true, verification: true } })
      : [];
    const badge = new Map(guardIds.map((g) => [g, guardLicenceBadge(licences.filter((l) => l.guardId === g), now)]));
    const published = (s: (typeof shifts)[number]) => Boolean(s.publishedAt) || s.roster.status !== "DRAFT";

    const locations = scope.sites
      .filter((site) => site.active || shifts.some((s) => s.siteId === site.id))
      .map((site) => {
        const mine = shifts.filter((s) => s.siteId === site.id);
        const label = guardLabeller(scope.showNames);
        const onDuty = onDutyShifts.filter((s) => s.siteId === site.id);
        const rosteredNow = mine.filter((s) => s.startAt.getTime() <= t && s.endAt.getTime() > t).length;
        const laterToday = mine.filter((s) => s.startAt.getTime() > t && formatInTimeZone(s.startAt, scope.tz, "yyyy-MM-dd") === today && published(s)).length;
        const week = days.map((d) => mine.filter((s) => formatInTimeZone(s.startAt, scope.tz, "yyyy-MM-dd") === d && s.startAt >= dayStart && published(s)).length);
        return {
          id: site.id,
          name: site.name,
          onDuty: onDuty.length,
          rosteredNow,
          laterToday,
          week,
          guards: onDuty.map((s) => ({ shiftId: s.id, label: label(s.guardId, s.guard) ?? "Guard", clockInAt: s.clockInAt, until: s.endAt, licence: badge.get(s.guardId!) ?? "NONE" })),
        };
      });
    return NextResponse.json({
      at: now.toISOString(),
      days,
      showNames: scope.showNames,
      locations,
      totals: {
        onDuty: locations.reduce((n, l) => n + l.onDuty, 0),
        rosteredNow: locations.reduce((n, l) => n + l.rosteredNow, 0),
        laterToday: locations.reduce((n, l) => n + l.laterToday, 0),
      },
    });
  });
}
