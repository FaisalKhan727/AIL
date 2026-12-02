import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireClient } from "@/lib/api";
import { responseSla } from "@/lib/ops";
import { coverageBySite, dayKeys, hoursByDay, NOT_DELIVERABLE, responseMinutes } from "@/lib/client-portal";
import { addDayKey, guarded, localMidnight, portalScope, todayKey } from "@/lib/server/client-portal";
import { timesheetsWaiting } from "@/lib/server/client-timesheets";
import type { PortalSection } from "@/lib/client-timesheets";

const OPEN_INCIDENT = ["OPEN", "UNDER_REVIEW", "ESCALATED"];

// The client's home screen: today's coverage at each of their locations, the
// next seven days of rostered hours, open incidents and recent alarms.
export async function GET() {
  const auth = await requireClient();
  if ("error" in auth) return auth.error;
  return guarded(async () => {
    const scope = await portalScope(auth);
    const now = new Date();
    const today = todayKey(scope.tz, now);
    const dayStart = localMidnight(today, scope.tz);
    const weekEnd = localMidnight(addDayKey(today, 7), scope.tz);
    const days = dayKeys(now, 7, scope.tz);
    const ids = scope.siteIds;
    const on = (k: PortalSection) => scope.sections.includes(k);
    const [shifts, openIncidents, alarms, openRequests, waiting] = await Promise.all([
      prisma.shift.findMany({
        where: {
          companyId: auth.companyId,
          siteId: { in: ids },
          status: { notIn: NOT_DELIVERABLE },
          startAt: { lt: weekEnd },
          endAt: { gt: new Date(dayStart.getTime() - 16 * 3_600_000) },
        },
        select: { siteId: true, guardId: true, startAt: true, endAt: true, breakMins: true, status: true, clockInAt: true, clockOutAt: true, publishedAt: true, roster: { select: { status: true } } },
      }),
      on("incidents") ? prisma.incident.count({ where: { companyId: auth.companyId, siteId: { in: ids }, status: { in: OPEN_INCIDENT } } }) : 0,
      !on("patrols") ? [] : prisma.alarm.findMany({
        where: { companyId: auth.companyId, siteId: { in: ids } },
        orderBy: { triggeredAt: "desc" },
        take: 6,
        select: { id: true, ref: true, siteId: true, type: true, priority: true, status: true, triggeredAt: true, onSceneAt: true, resolvedAt: true, outcome: true },
      }),
      on("requests") ? prisma.clientRequest.count({ where: { companyId: auth.companyId, clientId: auth.clientId, status: { in: ["NEW", "ACKNOWLEDGED"] } } }) : 0,
      on("timesheets") ? timesheetsWaiting(auth.companyId, ids, now) : null,
    ]);
    // Coverage counts every shift running today; the week ahead only what's been published.
    const coverage = coverageBySite(shifts, now, today, scope.tz);
    const visible = shifts.filter((s) => (s.publishedAt || s.roster.status !== "DRAFT") && s.startAt >= dayStart);
    const week = hoursByDay(visible, days, scope.tz);
    const siteName = new Map(scope.sites.map((s) => [s.id, s.name]));
    const locations = scope.sites
      .filter((s) => s.active || coverage.has(s.id) || week.has(s.id))
      .map((s) => {
        const c = coverage.get(s.id) ?? { rosteredToday: 0, rosteredNow: 0, onDuty: 0, unfilledNow: 0 };
        const hours = week.get(s.id) ?? days.map(() => 0);
        return { id: s.id, name: s.name, address: s.address, ...c, week: hours, weekHours: Math.round(hours.reduce((a, b) => a + b, 0) * 100) / 100 };
      });
    return NextResponse.json({
      at: now.toISOString(),
      sections: scope.sections,
      timesheets: waiting,
      days,
      locations,
      totals: {
        locations: locations.length,
        onDuty: locations.reduce((n, l) => n + l.onDuty, 0),
        rosteredNow: locations.reduce((n, l) => n + l.rosteredNow, 0),
        weekHours: Math.round(locations.reduce((n, l) => n + l.weekHours, 0) * 100) / 100,
        openIncidents,
        openRequests,
      },
      alarms: alarms.map((a) => {
        const sla = responseSla(a, now);
        return { id: a.id, ref: a.ref, site: siteName.get(a.siteId) ?? "", type: a.type, priority: a.priority, status: a.status, triggeredAt: a.triggeredAt, responseMins: responseMinutes(a), sla: sla.state, targetMins: Math.round(sla.targetMs / 60_000), outcome: a.outcome };
      }),
    });
  });
}
