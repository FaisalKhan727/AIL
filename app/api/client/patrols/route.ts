import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireClient } from "@/lib/api";
import { patrolCompletion, responseSla } from "@/lib/ops";
import { responseMinutes } from "@/lib/client-portal";
import { addDayKey, dayParam, guarded, localMidnight, portalScope, todayKey } from "@/lib/server/client-portal";

const CLOSED = ["COMPLETED", "PARTIAL", "MISSED"];

// Patrol jobs on the client's runs and alarm responses at their locations,
// between ?from and ?to (local dates, inclusive, up to 93 days).
export async function GET(req: Request) {
  const auth = await requireClient();
  if ("error" in auth) return auth.error;
  return guarded(async () => {
    const scope = await portalScope(auth);
    const sp = new URL(req.url).searchParams;
    const now = new Date();
    const today = todayKey(scope.tz, now);
    let from = dayParam(sp.get("from"), addDayKey(today, -29));
    let to = dayParam(sp.get("to"), today);
    if (from > to) [from, to] = [to, from];
    if (Date.parse(to) - Date.parse(from) > 92 * 86_400_000) from = addDayKey(to, -92);
    const [jobs, alarms] = await Promise.all([
      prisma.patrolJob.findMany({
        // PatrolJob.date is a date-only value stored at UTC midnight.
        where: { companyId: auth.companyId, run: { clientId: auth.clientId, companyId: auth.companyId }, status: { in: CLOSED }, date: { gte: new Date(`${from}T00:00:00Z`), lte: new Date(`${to}T00:00:00Z`) } },
        select: {
          id: true, date: true, status: true, stopCount: true, startedAt: true, completedAt: true,
          run: { select: { code: true, name: true } },
          scans: { select: { status: true } },
        },
        orderBy: [{ date: "desc" }, { id: "asc" }],
        take: 1000,
      }),
      prisma.alarm.findMany({
        where: { companyId: auth.companyId, siteId: { in: scope.siteIds }, triggeredAt: { gte: localMidnight(from, scope.tz), lt: localMidnight(addDayKey(to, 1), scope.tz) } },
        select: { id: true, ref: true, siteId: true, zone: true, type: true, priority: true, status: true, verification: true, triggeredAt: true, dispatchedAt: true, onSceneAt: true, resolvedAt: true, outcome: true },
        orderBy: { triggeredAt: "desc" },
        take: 1000,
      }),
    ]);
    const site = new Map(scope.sites.map((s) => [s.id, s.name]));
    const jobRows = jobs.map((j) => {
      const scanned = j.scans.filter((s) => s.status === "SCANNED").length;
      return { id: j.id, date: j.date.toISOString().slice(0, 10), run: `${j.run.code} ${j.run.name}`, status: j.status, scanned, total: j.stopCount, pct: Math.round(patrolCompletion(scanned, j.stopCount) * 100), startedAt: j.startedAt, completedAt: j.completedAt };
    });
    const alarmRows = alarms.map((a) => {
      const sla = responseSla(a, now);
      const mins = responseMinutes(a);
      return {
        id: a.id, ref: a.ref, site: site.get(a.siteId) ?? "", zone: a.zone, type: a.type, priority: a.priority, status: a.status, verification: a.verification,
        triggeredAt: a.triggeredAt, onSceneAt: a.onSceneAt, resolvedAt: a.resolvedAt, outcome: a.outcome,
        responseMins: mins, sla: sla.state, targetMins: Math.round(sla.targetMs / 60_000),
        withinClientSla: mins === null ? null : mins <= scope.client.slaAlarmMins,
      };
    });
    const responded = alarmRows.filter((a) => a.responseMins !== null);
    const completedJobs = jobRows.filter((j) => j.status === "COMPLETED").length;
    return NextResponse.json({
      from,
      to,
      sla: { patrolPct: scope.client.slaPatrolPct, alarmMins: scope.client.slaAlarmMins },
      jobs: jobRows,
      alarms: alarmRows,
      totals: {
        jobs: jobRows.length,
        completedPct: jobRows.length ? Math.round((completedJobs / jobRows.length) * 1000) / 10 : null,
        checkpointsPct: jobRows.reduce((n, j) => n + j.total, 0) ? Math.round((jobRows.reduce((n, j) => n + j.scanned, 0) / jobRows.reduce((n, j) => n + j.total, 0)) * 1000) / 10 : null,
        alarms: alarmRows.length,
        avgResponseMins: responded.length ? Math.round(responded.reduce((n, a) => n + a.responseMins!, 0) / responded.length) : null,
        withinSlaPct: responded.length ? Math.round((responded.filter((a) => a.withinClientSla).length / responded.length) * 1000) / 10 : null,
      },
    });
  });
}
