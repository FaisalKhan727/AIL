// Everything the schedule grid shows for one roster, in one request: shifts
// with their conflicts and labour cost, per-employee and per-day totals, and
// who is on leave or unavailable on each day. Costs come from the same award
// engine as payroll, on rostered times.

import { formatInTimeZone } from "date-fns-tz";
import { wallDate } from "@/lib/tz-fast";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { shiftRows } from "@/lib/server/shift-rows";
import { calculatePay } from "@/lib/payroll";
import { checkShifts } from "@/lib/server/conflicts";
import { getPaySettings, holidaySet } from "@/lib/server/payroll";

const H = 3_600_000;
const r2 = (n: number) => Math.round(n * 100) / 100;

export async function scheduleFor(companyId: string, rosterId: string) {
  const roster = await prisma.roster.findFirst({ where: { id: rosterId, companyId } });
  if (!roster) return null;
  const { rules, tz, homeState } = await getPaySettings(companyId);
  const holidays = await holidaySet(companyId);

  const days: string[] = [];
  const first = formatInTimeZone(roster.startDate, tz, "yyyy-MM-dd");
  const last = formatInTimeZone(roster.endDate, tz, "yyyy-MM-dd");
  for (let d = first, i = 0; d <= last && i < 31; i++) {
    days.push(d);
    const n = new Date(`${d}T12:00:00Z`); n.setUTCDate(n.getUTCDate() + 1); d = n.toISOString().slice(0, 10);
  }

  const [shifts, guards, sites, availability, leave, subs] = await Promise.all([
    shiftRows(
      ["id", "guardId", "siteId", "startAt", "endAt", "breakMins", "role", "notes", "status", "publishedAt", "claimedAt", "templateId", "updatedAt", "clockInAt", "subcontractorId", "payRunId", "invoiceId", "tsStatus"] as const,
      Prisma.sql`s."rosterId" = ${roster.id} AND s.status <> 'CANCELLED'`,
    ),
    prisma.guard.findMany({ where: { companyId, active: true }, select: { id: true, firstName: true, lastName: true, employmentType: true, payRate: true, permanentNight: true, allowances: true, maxWeeklyHours: true }, orderBy: [{ firstName: "asc" }, { lastName: "asc" }] }),
    prisma.site.findMany({ where: { companyId }, select: { id: true, name: true, active: true, billRate: true, allowances: true, state: true }, orderBy: { name: "asc" } }),
    prisma.availability.findMany({ where: { companyId } }),
    prisma.leaveRequest.findMany({ where: { companyId, status: { in: ["APPROVED", "PENDING"] }, endDate: { gte: new Date(`${first}T00:00:00Z`) }, startDate: { lte: new Date(`${last}T00:00:00Z`) } } }),
    prisma.subcontractor.findMany({ where: { companyId, status: "ACTIVE" }, select: { id: true, name: true }, orderBy: { name: "asc" } }),
  ]);

  // Conflicts for every shift (open ones are only checked for shape).
  const issues = await checkShifts(companyId, shifts.map((s) => ({ id: s.id, guardId: s.guardId, siteId: s.siteId, start: s.startAt, end: s.endAt, breakMins: s.breakMins })));

  // Labour cost per shift from the award engine, plus super on ordinary-time earnings.
  const siteBy = new Map(sites.map((s) => [s.id, s]));
  const cost = new Map<string, number>();
  const byGuard = new Map<string, typeof shifts>();
  for (const s of shifts) if (s.guardId) { const l = byGuard.get(s.guardId); if (l) l.push(s); else byGuard.set(s.guardId, [s]); }
  for (const g of guards) {
    const mine = byGuard.get(g.id) ?? [];
    const rate = g.payRate ? Number(g.payRate) : 0;
    if (!mine.length || !rate) continue;
    const lines = calculatePay(
      mine.map((s) => ({ id: s.id, start: s.startAt, end: s.endAt, breakMins: s.breakMins, siteAllowances: siteBy.get(s.siteId)?.allowances ?? [], state: siteBy.get(s.siteId)?.state ?? homeState })),
      { employmentType: g.employmentType, baseRate: rate, permanentNight: g.permanentNight, allowances: g.allowances },
      rules, holidays, tz,
    );
    for (const l of lines) cost.set(l.shiftId, (cost.get(l.shiftId) ?? 0) + l.amount * (l.superable ? 1 + rules.superRate / 100 : 1));
  }

  const hours = (s: { startAt: Date; endAt: Date; breakMins: number }) => Math.max(0, (s.endAt.getTime() - s.startAt.getTime()) / H - s.breakMins / 60);
  const dayOf = (d: Date) => wallDate(d, tz);
  const out = shifts.map((s, i) => {
    const site = siteBy.get(s.siteId);
    const h = hours(s);
    return {
      id: s.id, guardId: s.guardId, siteId: s.siteId, start: s.startAt.toISOString(), end: s.endAt.toISOString(), day: dayOf(s.startAt),
      breakMins: s.breakMins, role: s.role, notes: s.notes, status: s.status, published: Boolean(s.publishedAt), templateId: s.templateId, subcontractorId: s.subcontractorId,
      locked: Boolean(s.payRunId || s.invoiceId || s.clockInAt || s.tsStatus === "APPROVED"),
      hours: r2(h), cost: s.guardId ? r2(cost.get(s.id) ?? 0) : null, revenue: site?.billRate ? r2(h * Number(site.billRate)) : null,
      issues: issues[i],
    };
  });

  // Totals
  const perEmployee: Record<string, { hours: number; cost: number }> = {};
  const perDay: Record<string, { hours: number; cost: number; open: number }> = Object.fromEntries(days.map((d) => [d, { hours: 0, cost: 0, open: 0 }]));
  for (const s of out) {
    const d = perDay[s.day] ?? (perDay[s.day] = { hours: 0, cost: 0, open: 0 });
    d.hours = r2(d.hours + s.hours); d.cost = r2(d.cost + (s.cost ?? 0));
    if (!s.guardId) { d.open++; continue; }
    const e = perEmployee[s.guardId] ?? (perEmployee[s.guardId] = { hours: 0, cost: 0 });
    e.hours = r2(e.hours + s.hours); e.cost = r2(e.cost + (s.cost ?? 0));
  }
  const totalCost = r2(out.reduce((n, s) => n + (s.cost ?? 0), 0));
  const revenue = r2(out.filter((s) => s.guardId).reduce((n, s) => n + (s.revenue ?? 0), 0));

  const usedSites = new Set(shifts.map((x) => x.siteId));

  // Who can't work which day: approved leave, pending leave, unavailability.
  const away: Record<string, Record<string, "LEAVE" | "LEAVE_PENDING" | "UNAVAILABLE" | "PARTIAL">> = {};
  const mark = (g: string, d: string, v: "LEAVE" | "LEAVE_PENDING" | "UNAVAILABLE" | "PARTIAL") => {
    const rank = { LEAVE: 3, LEAVE_PENDING: 2, UNAVAILABLE: 2, PARTIAL: 1 } as const;
    const m = (away[g] ??= {});
    if (!m[d] || rank[v] > rank[m[d]]) m[d] = v;
  };
  for (const l of leave) for (const d of days) if (d >= l.startDate.toISOString().slice(0, 10) && d <= l.endDate.toISOString().slice(0, 10)) mark(l.guardId, d, l.status === "APPROVED" ? "LEAVE" : "LEAVE_PENDING");
  for (const a of availability) {
    if (a.kind !== "UNAVAILABLE") continue;
    for (const d of days) {
      const dow = new Date(`${d}T12:00:00Z`).getUTCDay();
      if (a.date ? a.date.toISOString().slice(0, 10) === d : a.dayOfWeek === dow) mark(a.guardId, d, a.startTime ? "PARTIAL" : "UNAVAILABLE");
    }
  }

  return {
    roster: { id: roster.id, name: roster.name, status: roster.status, startDate: roster.startDate.toISOString(), endDate: roster.endDate.toISOString() },
    tz,
    days,
    employees: guards.map((g) => ({ id: g.id, name: `${g.firstName} ${g.lastName}`, employmentType: g.employmentType, payRate: g.payRate ? Number(g.payRate) : null, maxWeeklyHours: g.maxWeeklyHours })),
    sites: sites.filter((s) => s.active || usedSites.has(s.id)).map((s, i) => ({ id: s.id, name: s.name, colour: i % 8, billRate: s.billRate ? Number(s.billRate) : null })),
    shifts: out,
    subcontractors: subs,
    perEmployee,
    perDay,
    away,
    totals: {
      shifts: out.length,
      hours: r2(out.reduce((n, s) => n + s.hours, 0)),
      cost: totalCost,
      revenue,
      margin: revenue ? r2(((revenue - totalCost) / revenue) * 100) : null,
      open: out.filter((s) => !s.guardId).length,
      unconfirmed: out.filter((s) => s.guardId && s.status === "PENDING").length,
      unpublished: out.filter((s) => s.guardId && !s.published).length,
      blocks: out.filter((s) => s.issues.some((c) => c.severity === "block")).length,
      warnings: out.filter((s) => s.issues.some((c) => c.severity === "warn")).length,
    },
    version: shifts.reduce((m, s) => Math.max(m, s.updatedAt.getTime()), 0),
  };
}

export type Schedule = NonNullable<Awaited<ReturnType<typeof scheduleFor>>>;
