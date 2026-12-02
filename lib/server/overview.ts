// The overview: what's happening now, what needs a decision, and this week's
// labour cost against what it bills. Every figure is computed from records
// (shifts, clock events, pay rules, bill rates, licences); nothing is
// estimated from averages, and where data is missing the result says so.

import { prisma } from "@/lib/prisma";
import { moduleOn } from "@/lib/server/modules";
import { licenceStatus } from "@/lib/licences";
import { hrActionCounts } from "@/lib/server/hr";
import { endOfDayInTz, endOfWeekSun, startOfDayInTz, startOfWeekMon } from "@/lib/date";
import { getPaySettings } from "@/lib/server/payroll";
import { shiftEconomics, unassignedSummary } from "@/lib/server/profitability";
import { overBudget } from "@/lib/server/budgets";
import { bucketOf, groupRows, localDate, periodRange, totalsOf } from "@/lib/profitability";
import { livePicture } from "@/lib/server/live";

const H = 3_600_000;
const r2 = (n: number) => Math.round(n * 100) / 100;
const moneyShort = (n: number) => `$${Math.round(n).toLocaleString("en-AU")}`;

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

  const weekFrom = localDate(weekStart, tz), weekTo = localDate(weekEnd, tz);
  const monthStart = bucketOf(localDate(now, tz), "MONTH");
  const monthEnd = periodRange("MONTH", monthStart).end;

  const [todayShifts, timesheets, disputed, licences, overdueInvoices, openAlarms, overdueTraining, unconfirmed24, subs, labourBudgets, clientQueries] = await Promise.all([
    prisma.shift.findMany({
      where: { companyId, status: { notIn: ["CANCELLED", "REJECTED"] }, startAt: { gte: dayStart, lte: dayEnd } },
      select: { guardId: true, startAt: true, endAt: true, breakMins: true },
    }),
    prisma.shift.count({ where: { companyId, guardId: { not: null }, status: { in: ["CONFIRMED", "WORKED"] }, tsStatus: "PENDING", payRunId: null, startAt: { lte: now } } }),
    prisma.shift.count({ where: { companyId, tsStatus: "DISPUTED", payRunId: null } }),
    prisma.licence.findMany({ where: { companyId, guard: { active: true } }, select: { type: true, expiryDate: true, verification: true, guardId: true } }),
    prisma.invoice.findMany({ where: { companyId, status: "SENT", dueAt: { lt: now } }, select: { id: true } }),
    moduleOn(companyId, "security").then((on) => (on ? prisma.alarm.count({ where: { companyId, status: { not: "RESOLVED" } } }) : 0)),
    prisma.enrollment.count({ where: { companyId, status: { not: "PASSED" }, dueAt: { lt: now }, course: { mandatory: true, active: true } } }),
    prisma.shift.count({ where: { companyId, status: "PENDING", guardId: { not: null }, startAt: { gte: now, lte: new Date(now.getTime() + 24 * H) } } }),
    prisma.subcontractor.findMany({ where: { companyId, status: "ACTIVE" }, select: { name: true, labourHireLicences: { select: { status: true } } } }),
    prisma.budget.count({ where: { companyId, period: "MONTH", periodStart: new Date(`${monthStart}T00:00:00.000Z`), labourCost: { not: null } } }),
    prisma.clientHoursQuery.count({ where: { companyId, status: "OPEN" } }),
  ]);
  const unlicensedSubs = subs.filter((s) => !s.labourHireLicences.some((l) => l.status === "ACTIVE") || s.labourHireLicences.some((l) => ["SUSPENDED", "CANCELLED", "EXPIRED", "REFUSED", "NOT_FOUND"].includes(l.status)));

  // Today
  const today = todayShifts;
  const todayHours = today.reduce((n, s) => n + Math.max(0, (s.endAt.getTime() - s.startAt.getTime()) / H - s.breakMins / 60), 0);

  // This week's labour cost and billable revenue, from the same engine as the
  // Reports page (lib/server/profitability.ts) so the two always agree. When
  // there are monthly labour budgets the run also covers the month, for the
  // forecast-over-budget alert.
  const ecoFrom = labourBudgets && monthStart < weekFrom ? monthStart : weekFrom;
  const ecoTo = labourBudgets && monthEnd > weekTo ? monthEnd : weekTo;
  const eco = await shiftEconomics(companyId, ecoFrom, ecoTo, now);
  const weekRows = eco.rows.filter((r) => r.date >= weekFrom && r.date <= weekTo);
  const wk = totalsOf(weekRows);
  const unassignedWeek = unassignedSummary(eco, weekFrom, weekTo);
  const allHours = wk.hours + unassignedWeek.hours;
  const uncosted = weekRows.filter((r) => !r.costed);
  const unrated = Array.from(new Set(uncosted.map((r) => r.guardId)));
  const unratedNames = Array.from(new Set(uncosted.map((r) => r.guardName)));
  const hoursByGuard = new Map<string, { name: string; hours: number }>();
  for (const r of weekRows) { const g = hoursByGuard.get(r.guardId) ?? { name: r.guardName, hours: 0 }; g.hours += r.hours; hoursByGuard.set(r.guardId, g); }
  const approaching = Array.from(hoursByGuard, ([guardId, g]) => ({ guardId, name: g.name, hours: r2(g.hours) })).filter((g) => g.hours >= settings.rules.weeklyOtHours * 0.9);
  const sites = groupRows(weekRows.filter((r) => r.revenue !== null), (r) => r.siteId, (r) => r.siteName).map((g) => {
    const t = totalsOf(g.rows);
    return { siteId: g.key, name: g.label, revenue: t.revenue, cost: t.cost, margin: t.marginPct };
  }).sort((a, b) => (a.margin ?? 0) - (b.margin ?? 0));
  const overBudgetList = labourBudgets ? await overBudget(companyId, monthStart, eco) : [];

  // Licences
  const expired = licences.filter((l) => licenceStatus(l, now) === "EXPIRED").length;
  const expiring30 = licences.filter((l) => l.expiryDate && l.expiryDate > now && l.expiryDate.getTime() - now.getTime() <= 30 * 24 * H).length;
  const expiring14 = licences.filter((l) => l.expiryDate && l.expiryDate > now && l.expiryDate.getTime() - now.getTime() <= 14 * 24 * H).length;
  const unverified = licences.filter((l) => l.verification === "UNVERIFIED").length;
  const hr = await hrActionCounts(companyId, now);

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
  add({ key: "clientqueries", severity: "normal", title: `${clientQueries} client ${clientQueries === 1 ? "query" : "queries"} about hours`, detail: "Clients asked for the hours on worked shifts to be adjusted. Those shifts aren't invoiced until you answer.", href: "/requests?tab=client", cta: "Answer" }, clientQueries > 0);
  add({ key: "expiring", severity: "normal", title: `${expiring14} ${expiring14 === 1 ? "licence expires" : "licences expire"} within 14 days`, detail: "Employees are reminded automatically; follow up with them.", href: "/compliance", cta: "Review" }, expiring14 > 0);
  add({ key: "hrdocs", severity: hr.expired ? "high" : "normal", title: `${hr.expired + hr.expiring} employee ${hr.expired + hr.expiring === 1 ? "document or visa needs" : "documents or visas need"} attention`, detail: `${hr.expired ? `${hr.expired} expired, ` : ""}${hr.expiring} expiring within 30 days. Employees and alert phones are reminded automatically.`, href: "/guards?documents=expiring", cta: "Review" }, hr.expired + hr.expiring > 0);
  add({ key: "onboarding", severity: "normal", title: `${hr.overdueOnboarding} ${hr.overdueOnboarding === 1 ? "employee has" : "employees have"} overdue onboarding items`, detail: "Paperwork or setup steps past their due date.", href: "/guards?onboarding=incomplete", cta: "Review" }, hr.overdueOnboarding > 0);
  add({ key: "training", severity: "normal", title: `${overdueTraining} overdue mandatory ${overdueTraining === 1 ? "course" : "courses"}`, detail: "Assigned training past its due date.", href: "/training", cta: "Review" }, overdueTraining > 0);
  add({ key: "invoices", severity: "normal", title: `${overdueInvoices.length} overdue ${overdueInvoices.length === 1 ? "invoice" : "invoices"}`, detail: "Sent and past their due date.", href: "/invoicing", cta: "Chase" }, overdueInvoices.length > 0);
  add({
    key: "budget", severity: "high",
    title: `${overBudgetList.length === 1 ? "1 labour budget is" : `${overBudgetList.length} labour budgets are`} forecast to go over this month`,
    detail: overBudgetList.slice(0, 3).map((b) => `${b.name}: ${moneyShort(b.forecast)} of ${moneyShort(b.budget)}`).join(", ") + (overBudgetList.length > 3 ? "…" : "") + ". Forecast is hours so far plus what's rostered for the rest of the month.",
    href: "/analytics?tab=budgets", cta: "Review",
  }, overBudgetList.length > 0);
  add({ key: "rates", severity: "normal", title: `${unrated.length} rostered ${unrated.length === 1 ? "employee has" : "employees have"} no pay rate`, detail: unratedNames.slice(0, 3).join(", ") + (unratedNames.length > 3 ? "…" : "") + ". Labour cost leaves them out.", href: "/guards", cta: "Fix" }, unrated.length > 0);

  return {
    at: now.toISOString(),
    live: live.counts,
    today: { shifts: today.length, assigned: today.filter((s) => s.guardId).length, hours: r2(todayHours) },
    week: {
      start: weekStart.toISOString(),
      shifts: wk.shifts + unassignedWeek.shifts,
      hours: r2(allHours),
      wages: wk.wages,
      super: wk.super,
      cost: wk.cost,
      revenue: wk.revenue,
      grossProfit: wk.margin,
      margin: wk.marginPct,
      billedShare: allHours ? r2((wk.billedHours / allHours) * 100) : 0,
      overtimeHours: wk.otHours,
      unratedEmployees: unrated.length,
      approachingOvertime: approaching.sort((a, b) => b.hours - a.hours).slice(0, 6),
      weeklyOtHours: settings.rules.weeklyOtHours,
      sites: sites.slice(0, 6),
    },
    compliance: { expired, expiring30, unverified, overdueTraining, hrExpired: hr.expired, hrExpiring: hr.expiring },
    timesheets: { pending: timesheets, disputed },
    actions,
  };
}
