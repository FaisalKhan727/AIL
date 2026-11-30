import { NextResponse } from "next/server";
import { moduleOn } from "@/lib/server/modules";
import { prisma } from "@/lib/prisma";
import { requireAdmin } from "@/lib/api";
import { licenceStatus } from "@/lib/licences";
import { startOfWeekMon, endOfWeekSun, APP_TZ } from "@/lib/date";
import { requestsPendingCount } from "@/lib/server/self-service";

export async function GET() {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;

  const companyId = auth.companyId;

  // Same timezone-awareness as /api/timesheets: on a UTC server, boundaries
  // computed from the server's local clock would put shifts near midnight
  // (Melbourne time) in the wrong day/week.
  const tzRow = await prisma.setting.findUnique({
    where: { companyId_key: { companyId, key: "timezone" } },
  });
  const tz = tzRow?.value || APP_TZ;

  const now = new Date();
  const weekStart = startOfWeekMon(now, tz);
  const weekEnd = endOfWeekSun(now, tz);
  const rosterScope = { roster: { companyId } };
  // Counts for the navigation badges (the Overview page has its own endpoint).
  const security = await moduleOn(companyId, "security");
  const [shiftsThisWeek, pendingCount, rejectedCount, activeGuards, licences, activeAlarms, openIncidents, activePatrols] = await Promise.all([
    prisma.shift.count({ where: { ...rosterScope, startAt: { gte: weekStart, lte: weekEnd } } }),
    prisma.shift.count({ where: { ...rosterScope, status: "PENDING", startAt: { gte: now } } }),
    prisma.shift.count({ where: { ...rosterScope, status: "REJECTED", startAt: { gte: now } } }),
    prisma.guard.count({ where: { companyId, active: true } }),
    prisma.licence.findMany({
      where: { companyId, guard: { active: true } },
      select: { type: true, expiryDate: true, verification: true },
    }),
    security ? prisma.alarm.count({ where: { companyId, status: { not: "RESOLVED" } } }) : 0,
    prisma.incident.count({ where: { companyId, status: { in: ["OPEN", "UNDER_REVIEW", "ESCALATED"] } } }),
    security ? prisma.patrolJob.count({ where: { companyId, status: "ACTIVE" } }) : 0,
  ]);
  const [timesheetsToApprove, requestsPending] = await Promise.all([
    prisma.shift.count({
      where: { roster: { companyId }, guardId: { not: null }, status: { in: ["CONFIRMED", "WORKED"] }, tsStatus: { not: "APPROVED" }, payRunId: null, startAt: { lte: now } },
    }),
    requestsPendingCount(companyId),
  ]);

  // Anything an admin has to act on: lapsed, about to lapse, or unverified.
  const complianceAlerts = licences.filter((l) => {
    const s = licenceStatus(l, now);
    return s === "EXPIRED" || s === "URGENT" || s === "UNVERIFIED";
  }).length;

  return NextResponse.json({
    kpis: { shiftsThisWeek, pendingCount, rejectedCount, activeGuards, complianceAlerts, activeAlarms, openIncidents, activePatrols, timesheetsToApprove, requestsPending },
  });
}
