// The overview: what's happening now, what needs a decision, and this week's
// labour cost against what it bills. Every figure is computed from records
// (shifts, clock events, pay rules, bill rates, licences); nothing is
// estimated from averages, and where data is missing the result says so.

import { prisma } from "@/lib/prisma";
import { calculatePay, payTotals } from "@/lib/payroll";
import { licenceStatus } from "@/lib/licences";
import { endOfDayInTz, endOfWeekSun, startOfDayInTz, startOfWeekMon } from "@/lib/date";
import { actualTimes, getPaySettings, holidaySet } from "@/lib/server/payroll";
import { livePicture } from "@/lib/server/live";

const H = 3_600_000;
const r2 = (n: number) => Math.round(n * 100) / 100;

export interface Action {
  key: string;
  severity: "critical" | "high" | "normal";
  title: string;
  detail: string;
  href: string;
  cta: string;
}

export async function overview(companyId: string, now: Date = new Date()) {
  const settings = await getPaySettings(companyId);
  const tz = settings.tz;
  const dayStart = startOfDayInTz(now, tz), dayEnd = endOfDayInTz(now, tz);
  const weekStart = startOfWeekMon(now, tz), weekEnd = endOfWeekSun(now, tz);
  const live = await livePicture(companyId, now);

  const [weekShifts, holidays, timesheets, disputed, licences, overdueInvoices, openAlarms, overdueTraining, unconfirmed24, subs] = await Promise.all([
    prisma.shift.findMany({
      where: { roster: { companyId }, status: { notIn: ["CANCELLED", "REJECTED"] }, startAt: { gte: weekStart, lte: weekEnd } },
      select: {
        id: true, guardId: true, siteId: true, startAt: true, endAt: true, workedStart: true, workedEnd: true, clockOutAt: true, breakMins: true, allowanceClaims: true, shortBreakWaived: true,
        guard: { select: { id: true, firstName: true, lastName: true, employmentType: true, payRate: true, permanentNight: true, allowances: true } },
        site: { select: { id: true, name: true, billRate: true, allowances: true, state: true } },
      },
    }),
    holidaySet(companyId),
    prisma.shift.count({ where: { roster: { companyId }, guardId: { not: null }, status: { in: ["CONFIRMED", "WORKED"] }, tsStatus: "PENDING", payRunId: null, startAt: { lte: now } } }),
    prisma.shift.count({ where: { roster: { companyId }, tsStatus: "DISPUTED", payRunId: null } }),
    prisma.licence.findMany({ where: { companyId, guard: { active: true } }, select: { type: true, expiryDate: true, verification: true, guardId: true } }),
    prisma.invoice.findMany({ where: { companyId, status: "SENT", dueAt: { lt: now } }, select: { id: true } }),
    prisma.alarm.count({ where: { companyId, status: { not: "RESOLVED" } } }),
    prisma.enrollment.count({ where: { companyId, status: { not: "PASSED" }, dueAt: { lt: now }, course: { mandatory: true, active: true } } }),
    prisma.shift.count({ where: { roster: { companyId }, status: "PENDING", guardId: { not: null }, startAt: { gte: now, lte: new Date(now.getTime() + 24 * H) } } }),
    prisma.subcontractor.findMany({ where: { companyId, status: "ACTIVE" }, select: { name: true, labourHireLicences: { select: { status: true } } } }),
  ]);
  const unlicensedSubs = subs.filter((s) => !s.labourHireLicences.some((l) => l.status === "ACTIVE") || s.labourHireLicences.some((l) => ["SUSPENDED", "CANCELLED", "EXPIRED", "REFUSED", "NOT_FOUND"].includes(l.status)));

  // Today
  const today = weekShifts.filter((s) => s.startAt >= dayStart && s.startAt <= dayEnd);
  const todayHours = today.reduce((n, s) => n + Math.max(0, (s.endAt.getTime() - s.startAt.getTime()) / H - s.breakMins / 60), 0);

  // This week's labour cost (award engine on rostered or worked times) and
  // what it bills at each location's rate.
  const byGuard = new Map<string, typeof weekShifts>();
  for (const s of weekShifts) if (s.guardId) byGuard.set(s.guardId, [...(byGuard.get(s.guardId) ?? []), s]);
  let wages = 0, ote = 0, hours = 0, otHours = 0;
  const unrated: string[] = [];
  const approaching: { guardId: string; name: string; hours: number }[] = [];
  const costBySite = new Map<string, number>();
  for (const [guardId, list] of byGuard) {
    const g = list[0].guard!;
    const h = list.reduce((n, s) => { const t = actualTimes(s); return n + Math.max(0, (t.end.getTime() - t.start.getTime()) / H - s.breakMins / 60); }, 0);
    if (h >= settings.rules.weeklyOtHours * 0.9) approaching.push({ guardId, name: `${g.firstName} ${g.lastName}`, hours: r2(h) });
    const rate = g.payRate ? Number(g.payRate) : 0;
    if (!rate) { unrated.push(`${g.firstName} ${g.lastName}`); continue; }
    const lines = calculatePay(
      list.map((s) => ({ id: s.id, ...actualTimes(s), breakMins: s.breakMins, siteAllowances: s.site.allowances, shortBreakWaived: s.shortBreakWaived, state: s.site.state ?? settings.homeState })),
      { employmentType: g.employmentType, baseRate: rate, permanentNight: g.permanentNight, allowances: g.allowances },
      settings.rules, holidays, tz,
    );
    const t = payTotals(lines, settings.rules.superRate);
    wages += t.gross; ote += t.ote; hours += t.hours;
    otHours += lines.filter((l) => l.category.startsWith("OT_")).reduce((n, l) => n + l.minutes / 60, 0);
    for (const l of lines) {
      const siteId = list.find((s) => s.id === l.shiftId)?.siteId;
      if (siteId) costBySite.set(siteId, (costBySite.get(siteId) ?? 0) + l.amount);
    }
  }
  const superCost = r2((ote * settings.rules.superRate) / 100);
  let revenue = 0, billedHours = 0, allHours = 0;
  const revBySite = new Map<string, { name: string; revenue: number }>();
  for (const s of weekShifts) {
    const h = Math.max(0, (s.endAt.getTime() - s.startAt.getTime()) / H - s.breakMins / 60);
    allHours += h;
    const rate = s.site.billRate ? Number(s.site.billRate) : 0;
    if (!rate) continue;
    billedHours += h;
    revenue += h * rate;
    const e = revBySite.get(s.siteId) ?? { name: s.site.name, revenue: 0 };
    e.revenue += h * rate;
    revBySite.set(s.siteId, e);
  }
  const cost = r2(wages + superCost);
  const sites = Array.from(revBySite, ([id, v]) => {
    const c = r2((costBySite.get(id) ?? 0) * (1 + settings.rules.superRate / 100));
    return { siteId: id, name: v.name, revenue: r2(v.revenue), cost: c, margin: v.revenue ? r2(((v.revenue - c) / v.revenue) * 100) : null };
  }).sort((a, b) => (a.margin ?? 0) - (b.margin ?? 0));

  // Licences
  const expired = licences.filter((l) => licenceStatus(l, now) === "EXPIRED").length;
  const expiring30 = licences.filter((l) => l.expiryDate && l.expiryDate > now && l.expiryDate.getTime() - now.getTime() <= 30 * 24 * H).length;
  const expiring14 = licences.filter((l) => l.expiryDate && l.expiryDate > now && l.expiryDate.getTime() - now.getTime() <= 14 * 24 * H).length;
  const unverified = licences.filter((l) => l.verification === "UNVERIFIED").length;

  // Prioritised action centre
  const actions: Action[] = [];
  const add = (a: Action, when: boolean) => { if (when) actions.push(a); };
  const c = live.counts;
  add({ key: "missed", severity: "critical", title: `${c.missed} ${c.missed === 1 ? "employee hasn't" : "employees haven't"} clocked in`, detail: "Their shift started more than 15 minutes ago.", href: "/live", cta: "Resolve" }, c.missed > 0);
  add({ key: "unfilled", severity: "critical", title: `${c.unfilled} ${c.unfilled === 1 ? "shift has" : "shifts have"} no one assigned`, detail: "Starting in the next 12 hours, or already under way.", href: "/live", cta: "Assign" }, c.unfilled > 0);
  add({ key: "alarms", severity: "critical", title: `${openAlarms} open ${openAlarms === 1 ? "alarm" : "alarms"}`, detail: "Waiting for dispatch or resolution.", href: "/alarms", cta: "Open" }, openAlarms > 0);
  add({ key: "expired", severity: "high", title: `${expired} expired ${expired === 1 ? "licence" : "licences"}`, detail: "Those employees can't be rostered until they're renewed.", href: "/compliance", cta: "Review" }, expired > 0);
  add({ key: "unconfirmed", severity: "high", title: `${unconfirmed24} ${unconfirmed24 === 1 ? "shift isn't" : "shifts aren't"} confirmed`, detail: "Starting in the next 24 hours.", href: "/rosters", cta: "Follow up" }, unconfirmed24 > 0);
  add({ key: "noclockout", severity: "high", title: `${c.noClockOut} ${c.noClockOut === 1 ? "employee hasn't" : "employees haven't"} clocked out`, detail: "Their shift ended more than 15 minutes ago.", href: "/live", cta: "Check" }, c.noClockOut > 0);
  add({ key: "labourhire", severity: "high", title: `${unlicensedSubs.length} ${unlicensedSubs.length === 1 ? "subcontractor has" : "subcontractors have"} no current labour hire licence`, detail: unlicensedSubs.slice(0, 3).map((s) => s.name).join(", ") + ". Using an unlicensed provider is an offence in states with a scheme.", href: "/subcontractors", cta: "Check" }, unlicensedSubs.length > 0);
  add({ key: "timesheets", severity: "normal", title: `${timesheets} ${timesheets === 1 ? "timesheet" : "timesheets"} to approve`, detail: disputed ? `${disputed} disputed.` : "Approve them before the pay run.", href: "/timesheets", cta: "Approve" }, timesheets > 0);
  add({ key: "expiring", severity: "normal", title: `${expiring14} ${expiring14 === 1 ? "licence expires" : "licences expire"} within 14 days`, detail: "Employees are reminded automatically; follow up with them.", href: "/compliance", cta: "Review" }, expiring14 > 0);
  add({ key: "training", severity: "normal", title: `${overdueTraining} overdue mandatory ${overdueTraining === 1 ? "course" : "courses"}`, detail: "Assigned training past its due date.", href: "/training", cta: "Review" }, overdueTraining > 0);
  add({ key: "invoices", severity: "normal", title: `${overdueInvoices.length} overdue ${overdueInvoices.length === 1 ? "invoice" : "invoices"}`, detail: "Sent and past their due date.", href: "/invoicing", cta: "Chase" }, overdueInvoices.length > 0);
  add({ key: "rates", severity: "normal", title: `${unrated.length} rostered ${unrated.length === 1 ? "employee has" : "employees have"} no pay rate`, detail: unrated.slice(0, 3).join(", ") + (unrated.length > 3 ? "…" : "") + ". Labour cost leaves them out.", href: "/guards", cta: "Fix" }, unrated.length > 0);

  return {
    at: now.toISOString(),
    live: live.counts,
    today: { shifts: today.length, assigned: today.filter((s) => s.guardId).length, hours: r2(todayHours) },
    week: {
      start: weekStart.toISOString(),
      shifts: weekShifts.length,
      hours: r2(allHours),
      wages: r2(wages),
      super: superCost,
      cost,
      revenue: r2(revenue),
      grossProfit: r2(revenue - cost),
      margin: revenue ? r2(((revenue - cost) / revenue) * 100) : null,
      billedShare: allHours ? r2((billedHours / allHours) * 100) : 0,
      overtimeHours: r2(otHours),
      unratedEmployees: unrated.length,
      approachingOvertime: approaching.sort((a, b) => b.hours - a.hours).slice(0, 6),
      weeklyOtHours: settings.rules.weeklyOtHours,
      sites: sites.slice(0, 6),
    },
    compliance: { expired, expiring30, unverified, overdueTraining },
    timesheets: { pending: timesheets, disputed },
    actions,
  };
}
