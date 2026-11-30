// Client service reports: what was delivered for one client over a period,
// built only from recorded data (shifts and clock times, incidents, alarms,
// patrol scans, inspections). The pure figures live in lib/service-reports.ts.
//
// Hours use the same time rules as payroll and the profitability engine
// (periodBounds for the company's local dates, actualTimes for corrected
// worked times), but not the cost engine: a client's report needs hours,
// not wages, and must not depend on pay rates being set up.
import type { Prisma } from "@prisma/client";
import { formatInTimeZone } from "date-fns-tz";
import { prisma } from "@/lib/prisma";
import { refLabel } from "@/lib/ops";
import { localDate } from "@/lib/profitability";
import { periodBounds } from "@/lib/server/payroll";
import { companyTz } from "@/lib/server/inspections";
import { newPublicToken } from "@/lib/server/documents";
import { patrolReport } from "@/lib/patrol/report";
import { fieldOpsReport } from "@/lib/server/field-ops/report";
import {
  DEFAULT_GRACE_MINS, alarmSummary, countBy, guardingSummary, patrolSummary, responseMins, summarise,
} from "@/lib/service-reports";

const r1 = (n: number) => Math.round(n * 10) / 10;

export async function graceMins(companyId: string): Promise<number> {
  const row = await prisma.setting.findUnique({ where: { companyId_key: { companyId, key: "late_grace_mins" } } });
  const n = row && /^\d+$/.test(row.value) ? Number(row.value) : DEFAULT_GRACE_MINS;
  return Math.min(120, n);
}

export type ServiceReportData = Awaited<ReturnType<typeof buildServiceReport>>;

/** The report for a client over local dates from..to (inclusive). Null when the client isn't the company's. */
export async function buildServiceReport(companyId: string, clientId: string, from: string, to: string, now: Date = new Date()) {
  const client = await prisma.client.findFirst({ where: { id: clientId, companyId }, select: { id: true, name: true, contactName: true, slaAlarmMins: true, slaPatrolPct: true, address: true } });
  if (!client) return null;
  const [tz, grace] = await Promise.all([companyTz(companyId), graceMins(companyId)]);
  const b = periodBounds(from, to, tz);
  const sites = await prisma.site.findMany({ where: { companyId, clientId }, select: { id: true, name: true, address: true }, orderBy: { name: "asc" } });
  const siteIds = sites.map((s) => s.id);
  const siteName = new Map(sites.map((s) => [s.id, s.name]));
  const dFrom = new Date(`${from}T00:00:00.000Z`), dTo = new Date(`${to}T00:00:00.000Z`);
  const today = formatInTimeZone(now, tz, "yyyy-MM-dd");

  const [shifts, incidents, alarms, jobs, inspections] = await Promise.all([
    prisma.shift.findMany({
      // Published shifts only: a draft roster was never promised to the client.
      where: { siteId: { in: siteIds }, startAt: { gte: b.from, lt: b.to }, publishedAt: { not: null } },
      select: { id: true, siteId: true, guardId: true, status: true, startAt: true, endAt: true, clockInAt: true, clockOutAt: true, workedStart: true, workedEnd: true },
    }),
    prisma.incident.findMany({
      where: { companyId, siteId: { in: siteIds }, occurredAt: { gte: b.from, lt: b.to } },
      select: { id: true, ref: true, siteId: true, type: true, severity: true, status: true, narrative: true, occurredAt: true },
      orderBy: { occurredAt: "asc" },
    }),
    prisma.alarm.findMany({
      where: { companyId, siteId: { in: siteIds }, triggeredAt: { gte: b.from, lt: b.to } },
      select: { id: true, ref: true, siteId: true, type: true, priority: true, triggeredAt: true, onSceneAt: true, resolvedAt: true, verification: true, outcome: true },
      orderBy: { triggeredAt: "asc" },
    }),
    // Patrol jobs are dated by night (date-only); runs not yet due aren't counted.
    prisma.patrolJob.findMany({
      where: { companyId, run: { clientId }, date: { gte: dFrom, lte: dTo < new Date(`${today}T00:00:00.000Z`) ? dTo : new Date(`${today}T00:00:00.000Z`) }, status: { not: "SCHEDULED" } },
      select: { id: true, date: true, status: true, stopCount: true, windowStart: true, startedAt: true, run: { select: { code: true, name: true } }, scans: { select: { status: true, stopId: true, stopName: true, at: true, flags: true } } },
      orderBy: { date: "asc" },
    }),
    prisma.inspection.findMany({
      where: { companyId, siteId: { in: siteIds }, completedAt: { gte: b.from, lt: b.to } },
      select: { id: true, siteId: true, templateName: true, completedAt: true, score: true, result: true, criticalFailed: true, inspectorName: true, actions: { select: { status: true } } },
      orderBy: { completedAt: "asc" },
    }),
  ]);

  // Optional: occurrence book and attached forms (null when neither applies).
  const fieldOps = await fieldOpsReport(companyId, siteIds, b, tz, (id) => siteName.get(id) ?? "");
  const guarding = guardingSummary(shifts, sites, { graceMins: grace, now, tz, from, to });
  const alarmStats = alarmSummary(alarms, client.slaAlarmMins);
  const patrolJobs = jobs.map((j) => ({ id: j.id, status: j.status, stopCount: j.stopCount, scanned: j.scans.filter((s) => s.status === "SCANNED").length }));
  const patrols = patrolSummary(patrolJobs, client.slaPatrolPct);
  // Checkpoint detail (lib/patrol/report.ts): which checkpoints were missed, late tours, pace.
  const checkpoints = patrolReport(jobs, now);

  return {
    version: 1,
    generatedAt: now.toISOString(),
    tz, from, to, graceMins: grace,
    client: { id: client.id, name: client.name, contactName: client.contactName, address: client.address, slaAlarmMins: client.slaAlarmMins, slaPatrolPct: client.slaPatrolPct },
    sites: sites.map((s) => ({ id: s.id, name: s.name, address: s.address })),
    guarding,
    incidents: {
      total: incidents.length,
      byType: countBy(incidents, (i) => i.type),
      bySeverity: countBy(incidents, (i) => i.severity),
      rows: incidents.map((i) => ({
        id: i.id, ref: refLabel("INC", i.ref), date: localDate(i.occurredAt, tz), time: formatInTimeZone(i.occurredAt, tz, "HH:mm"),
        siteName: siteName.get(i.siteId) ?? "", type: i.type, severity: i.severity, status: i.status, summary: summarise(i.narrative),
      })),
    },
    alarms: {
      ...alarmStats,
      rows: alarms.map((a) => {
        const m = responseMins(a);
        return {
          id: a.id, ref: refLabel("ALM", a.ref), date: localDate(a.triggeredAt, tz), time: formatInTimeZone(a.triggeredAt, tz, "HH:mm"),
          siteName: siteName.get(a.siteId) ?? "", type: a.type, priority: a.priority, verification: a.verification,
          responseMins: m === null ? null : r1(m), withinSla: m === null ? null : m <= client.slaAlarmMins,
        };
      }),
    },
    patrols: {
      ...patrols,
      lateTours: checkpoints.lateTours,
      avgGapMins: checkpoints.avgGapMins,
      missedCheckpoints: checkpoints.missedCheckpoints.slice(0, 10).map((m) => ({ name: m.name, count: m.count })),
      rows: jobs.map((j, i) => ({ id: j.id, date: j.date.toISOString().slice(0, 10), run: `${j.run.code} ${j.run.name}`, status: j.status, stopCount: j.stopCount, scanned: patrolJobs[i].scanned })),
    },
    inspections: {
      total: inspections.length,
      avgScore: inspections.length ? Math.round(inspections.reduce((n, x) => n + x.score, 0) / inspections.length) : null,
      passed: inspections.filter((x) => x.result === "PASS").length,
      attention: inspections.filter((x) => x.result === "ATTENTION").length,
      failed: inspections.filter((x) => x.result === "FAIL").length,
      rows: inspections.map((x) => ({
        id: x.id, date: localDate(x.completedAt, tz), siteName: siteName.get(x.siteId) ?? "", template: x.templateName, inspector: x.inspectorName,
        score: x.score, result: x.result, criticalFailed: x.criticalFailed, openActions: x.actions.filter((a) => a.status === "OPEN").length,
      })),
    },
    ...(fieldOps ? { fieldOps } : {}),
  };
}

/** Freeze a report: the snapshot never changes, whatever happens to the records later. */
export async function issueServiceReport(companyId: string, issuedBy: string, report: ServiceReportData & object) {
  return prisma.serviceReport.create({
    data: {
      companyId, clientId: report.client.id, from: report.from, to: report.to, issuedBy,
      snapshot: report as unknown as Prisma.InputJsonValue, publicToken: newPublicToken(),
    },
    select: { id: true, publicToken: true, issuedAt: true },
  });
}

/**
 * Issued reports for one client, newest first, without the snapshot body.
 * For the client portal: link each to /r/<publicToken>.
 */
export async function serviceReportsForClient(companyId: string, clientId: string) {
  return prisma.serviceReport.findMany({
    where: { companyId, clientId },
    orderBy: { issuedAt: "desc" },
    select: { id: true, clientId: true, from: true, to: true, issuedAt: true, issuedBy: true, publicToken: true },
  });
}

/** An issued report by its public token, or null. */
export async function serviceReportByToken(token: string) {
  if (!/^[A-Za-z0-9_-]{20,100}$/.test(token)) return null;
  return prisma.serviceReport.findUnique({ where: { publicToken: token } });
}
