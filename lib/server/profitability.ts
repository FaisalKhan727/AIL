// Profitability engine: labour cost and billable revenue per shift for a range
// of local dates, then rolled up by client, location, employee, week and
// month, beside what was actually invoiced and paid.
//
// Costs are worked out exactly as a pay run would (lib/server/payroll.ts
// buildLines): the award engine per employee, each shift under the approved
// rule version in force on its local start date, with weekly overtime
// counted from the Monday of the first week and the short-break check
// against the employee's previous shift. Revenue is priced as an invoice
// would be (lib/server/invoices.ts billableShifts): the location's bill
// rates, penalty bill rates, state and part-day public holidays.
//
// Which times are used: an approved timesheet is "actual" (worked times);
// anything else is "estimated" at the rostered times. Everything is loaded
// in a handful of batched queries, so a month of ~10k shifts is fine.

import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { byIds, shiftRows, sqlTime } from "@/lib/server/shift-rows";
import { calculatePay, weekKey } from "@/lib/payroll";
import { priceShift } from "@/lib/billing";
import { groupByVersion } from "@/lib/payroll-versions";
import { ruleVersions } from "@/lib/server/rule-sets";
import { actualTimes, getPaySettings, holidaySet, parseClaims, periodBounds } from "@/lib/server/payroll";
import { siteRates, rateSelect } from "@/lib/server/invoices";
import { getDocSettings } from "@/lib/server/documents";
import {
  bucketOf, bucketsBetween, costByShift, groupRows, localDate, totalsOf,
  type ShiftCost, type ShiftRow, type Totals,
} from "@/lib/profitability";

/** Shifts that never happened or were never going to. */
const NOT_WORKED = ["CANCELLED", "REJECTED", "NO_SHOW"];
const r2 = (n: number) => Math.round(n * 100) / 100;
const H = 3_600_000;

export interface Economics {
  tz: string;
  start: string;
  end: string;
  rows: ShiftRow[];
  /** Locations with shifts in the range but no base bill rate. */
  unratedSites: { id: string; name: string; clientName: string; hours: number }[];
  /** Employees with shifts in the range but no pay rate (their cost is left out). */
  noPayRate: { id: string; name: string; shifts: number }[];
  /** Shifts with no one assigned (local start date, rostered paid hours): no labour cost or revenue is counted for them. */
  unassigned: { date: string; hours: number }[];
}

/**
 * Per-shift economics for shifts starting on local dates start..end
 * (inclusive). `now` decides which shifts have started (actual to date).
 */
export async function shiftEconomics(companyId: string, start: string, end: string, now: Date = new Date()): Promise<Economics> {
  const [settings, holidays, docs, versions] = await Promise.all([getPaySettings(companyId), holidaySet(companyId), getDocSettings(companyId), ruleVersions(companyId)]);
  const tz = settings.tz;
  const night = { start: docs.template.nightStart, end: docs.template.nightEnd };
  const { from, to } = periodBounds(start, end, tz);
  // Weekly overtime depends on earlier hours in the same Monday–Sunday week.
  const ctxFrom = periodBounds(weekKey(start), start, tz).from;

  // Plain rows, then the employees and locations they refer to (lib/server/shift-rows.ts).
  const shiftData = await shiftRows(
    ["id", "guardId", "siteId", "startAt", "endAt", "workedStart", "workedEnd", "clockOutAt", "breakMins", "allowanceClaims", "shortBreakWaived", "tsStatus", "invoiceId"] as const,
    Prisma.sql`s."companyId" = ${companyId} AND s.status <> ALL(${NOT_WORKED}::text[]) AND s."startAt" >= ${sqlTime(ctxFrom)} AND s."startAt" < ${sqlTime(to)}`,
  );
  const [guardBy, siteBy] = await Promise.all([
    byIds(shiftData.map((s) => s.guardId), (ids) => prisma.guard.findMany({ where: { id: { in: ids } }, select: { id: true, firstName: true, lastName: true, employmentType: true, payRate: true, permanentNight: true, allowances: true } })),
    byIds(shiftData.map((s) => s.siteId), (ids) => prisma.site.findMany({ where: { id: { in: ids } }, select: { id: true, name: true, clientId: true, state: true, allowances: true, client: { select: { name: true } }, ...rateSelect } })),
  ]);
  const shifts = shiftData.map((s) => ({ ...s, guard: s.guardId ? guardBy.get(s.guardId) ?? null : null, site: siteBy.get(s.siteId)! }));

  // Times used for each shift (see the header).
  const timesOf = (s: (typeof shifts)[number]) => (s.tsStatus === "APPROVED" ? actualTimes(s) : { start: s.startAt, end: s.endAt });

  const byGuard = new Map<string, typeof shifts>();
  for (const s of shifts) if (s.guardId) { const l = byGuard.get(s.guardId); if (l) l.push(s); else byGuard.set(s.guardId, [s]); }

  // Each employee's last worked shift before the window, in one query.
  const firstStart = new Map<string, Date>();
  for (const [g, list] of Array.from(byGuard)) firstStart.set(g, new Date(Math.min(...list.map((s) => timesOf(s).start.getTime()))));
  const prior = new Map<string, Date>();
  if (byGuard.size) {
    const earliest = new Date(Math.min(...Array.from(firstStart.values()).map((d) => d.getTime())));
    const prev = await prisma.shift.findMany({
      where: { guardId: { in: Array.from(byGuard.keys()) }, status: { in: ["CONFIRMED", "WORKED"] }, startAt: { gte: new Date(earliest.getTime() - 2 * 86_400_000), lt: ctxFrom } },
      select: { guardId: true, startAt: true, endAt: true, workedStart: true, workedEnd: true, clockOutAt: true },
      orderBy: { startAt: "asc" },
    });
    // Latest start before each employee's first shift wins (as priorShiftEnds does).
    for (const p of prev) {
      const first = firstStart.get(p.guardId!);
      if (first && p.startAt < first && p.startAt.getTime() >= first.getTime() - 2 * 86_400_000) prior.set(p.guardId!, actualTimes(p).end);
    }
  }

  const cost = new Map<string, ShiftCost>();
  const noPayRate: Economics["noPayRate"] = [];
  for (const [guardId, list] of Array.from(byGuard)) {
    const g = list[0].guard!;
    const rate = g.payRate ? Number(g.payRate) : 0;
    if (!rate) {
      const n = list.filter((s) => s.startAt >= from).length;
      if (n) noPayRate.push({ id: guardId, name: `${g.firstName} ${g.lastName}`, shifts: n });
      continue;
    }
    for (const grp of groupByVersion(versions, list, (s) => localDate(timesOf(s).start, tz))) {
      const rules = grp.version?.rules ?? settings.rules;
      const lines = calculatePay(
        grp.items.map((s) => ({
          id: s.id, ...timesOf(s), breakMins: s.breakMins, claims: parseClaims(s.allowanceClaims), siteAllowances: s.site.allowances,
          shortBreakWaived: s.shortBreakWaived, state: s.site.state ?? settings.homeState,
        })),
        { employmentType: g.employmentType, baseRate: rate, permanentNight: g.permanentNight, allowances: g.allowances },
        rules, holidays, tz, { priorEnd: prior.get(guardId) },
      );
      for (const [id, c] of Array.from(costByShift(lines, rules.superRate))) cost.set(id, c);
    }
  }

  const rows: ShiftRow[] = [];
  const unrated = new Map<string, { id: string; name: string; clientName: string; hours: number }>();
  const unassigned: Economics["unassigned"] = [];
  for (const s of shifts) {
    if (s.startAt < from) continue; // context only
    const t = timesOf(s);
    const paidH = Math.max(0, (t.end.getTime() - t.start.getTime()) / H - s.breakMins / 60);
    if (!s.guardId) { unassigned.push({ date: localDate(t.start, tz), hours: r2(paidH) }); continue; }
    const c = cost.get(s.id);
    const rates = siteRates(s.site);
    let revenue: number | null = null, billedHours: number | null = null;
    const hours = c ? c.hours : Math.round(paidH * 10000) / 10000;
    if (rates.base !== null) {
      const parts = priceShift({ ...t, breakMins: s.breakMins, state: s.site.state ?? settings.homeState }, rates, holidays, tz, night);
      revenue = r2(parts.reduce((n, p) => n + p.amount, 0));
      billedHours = r2(parts.reduce((n, p) => n + p.hours, 0));
    } else {
      const u = unrated.get(s.siteId) ?? { id: s.siteId, name: s.site.name, clientName: s.site.client?.name ?? "No client", hours: 0 };
      u.hours += hours;
      unrated.set(s.siteId, u);
    }
    const g = s.guard!;
    rows.push({
      shiftId: s.id,
      date: localDate(t.start, tz),
      basis: s.tsStatus === "APPROVED" ? "actual" : "estimated",
      clientId: s.site.clientId,
      clientName: s.site.client?.name ?? "No client",
      siteId: s.siteId,
      siteName: s.site.name,
      guardId: s.guardId,
      guardName: `${g.firstName} ${g.lastName}`,
      ...(c ?? { wages: 0, allowances: 0, super: 0, cost: 0, otHours: 0, otCost: 0, penaltyCost: 0 }),
      hours,
      costed: Boolean(c),
      billedHours,
      revenue,
      approved: s.tsStatus === "APPROVED",
      invoiced: Boolean(s.invoiceId),
      started: s.startAt < now,
    });
  }
  return {
    tz, start, end, rows,
    unratedSites: Array.from(unrated.values()).map((u) => ({ ...u, hours: r2(u.hours) })).sort((a, b) => b.hours - a.hours),
    noPayRate: noPayRate.sort((a, b) => b.shifts - a.shifts),
    unassigned,
  };
}

/** Count and hours of unassigned shifts, optionally for local dates from..to only. */
export function unassignedSummary(eco: Economics, from = eco.start, to = eco.end) {
  const list = eco.unassigned.filter((u) => u.date >= from && u.date <= to);
  return { shifts: list.length, hours: r2(list.reduce((n, u) => n + u.hours, 0)) };
}

// ---------------------------------------------------------------------------
// The report
// ---------------------------------------------------------------------------

export interface Actuals {
  /** Invoice lines dated in the range on invoices that aren't void (drafts included), ex GST. */
  invoiced: number;
  /** Finalised pay run lines with a work date in the range, plus super on the superable ones. */
  paidPayroll: number;
}

const zero = (): Actuals => ({ invoiced: 0, paidPayroll: 0 });

/**
 * Invoiced revenue and paid payroll for the range, by client, site and
 * employee. Invoice lines are dated by their service date (a weekly summary
 * line by its Monday), else the invoice's period start; pay lines by work
 * date. Lines are attributed to a location through their shift, or for
 * weekly summary lines by location name within the invoice's client.
 */
export async function actuals(companyId: string, start: string, end: string, knownShiftSite: Map<string, string>) {
  const s = new Date(`${start}T00:00:00.000Z`), e = new Date(`${end}T00:00:00.000Z`);
  const [invLines, payLines] = await Promise.all([
    prisma.invoiceLine.findMany({
      where: { invoice: { companyId, status: { not: "VOID" } }, OR: [{ serviceDate: { gte: s, lte: e } }, { serviceDate: null, invoice: { periodStart: { gte: s, lte: e } } }] },
      select: { quantity: true, unitPrice: true, shiftId: true, siteName: true, invoice: { select: { clientId: true } } },
    }),
    prisma.payRunLine.findMany({
      where: { payRun: { companyId, status: "FINALISED" }, workDate: { gte: s, lte: e } },
      select: { guardId: true, shiftId: true, amount: true, superable: true, payRun: { select: { superRate: true } } },
    }),
  ]);
  const missing = Array.from(new Set([...invLines, ...payLines].map((l) => l.shiftId).filter((id): id is string => !!id && !knownShiftSite.has(id))));
  const shiftSite = new Map(knownShiftSite);
  if (missing.length) {
    for (const x of await prisma.shift.findMany({ where: { id: { in: missing }, companyId }, select: { id: true, siteId: true } })) shiftSite.set(x.id, x.siteId);
  }
  const sites = await prisma.site.findMany({ where: { companyId }, select: { id: true, name: true, clientId: true } });
  const siteClient = new Map(sites.map((x) => [x.id, x.clientId]));
  const siteByName = new Map(sites.map((x) => [`${x.clientId}|${x.name}`, x.id]));

  const total = zero();
  const byClient = new Map<string, Actuals>(), bySite = new Map<string, Actuals>(), byGuard = new Map<string, Actuals>();
  const bump = (m: Map<string, Actuals>, k: string | null | undefined, f: keyof Actuals, v: number) => {
    if (!k) return;
    const a = m.get(k) ?? zero();
    a[f] += v;
    m.set(k, a);
  };
  for (const l of invLines) {
    const amount = Math.round(Number(l.quantity) * Number(l.unitPrice) * 100) / 100;
    const siteId = (l.shiftId && shiftSite.get(l.shiftId)) || (l.siteName ? siteByName.get(`${l.invoice.clientId}|${l.siteName}`) : undefined);
    total.invoiced += amount;
    bump(byClient, l.invoice.clientId, "invoiced", amount);
    bump(bySite, siteId, "invoiced", amount);
  }
  for (const l of payLines) {
    const amount = Number(l.amount) * (1 + (l.superable ? Number(l.payRun.superRate) / 100 : 0));
    const siteId = l.shiftId ? shiftSite.get(l.shiftId) : undefined;
    total.paidPayroll += amount;
    bump(bySite, siteId, "paidPayroll", amount);
    bump(byClient, siteId ? siteClient.get(siteId) : undefined, "paidPayroll", amount);
    bump(byGuard, l.guardId, "paidPayroll", amount);
  }
  const fin = (a: Actuals): Actuals => ({ invoiced: r2(a.invoiced), paidPayroll: r2(a.paidPayroll) });
  const finMap = (m: Map<string, Actuals>) => new Map(Array.from(m, ([k, v]) => [k, fin(v)]));
  return { total: fin(total), byClient: finMap(byClient), bySite: finMap(bySite), byGuard: finMap(byGuard), hasInvoices: invLines.length > 0, hasPayRuns: payLines.length > 0 };
}

export type ReportRow = Totals & { id: string; name: string; actual: Actuals };

/** The Reports page's profitability tab for local dates start..end. */
export async function profitabilityReport(companyId: string, start: string, end: string, now: Date = new Date()) {
  const eco = await shiftEconomics(companyId, start, end, now);
  const act = await actuals(companyId, start, end, new Map(eco.rows.map((r) => [r.shiftId, r.siteId])));
  const row = (id: string, name: string, rows: ShiftRow[], a: Actuals | undefined): ReportRow => ({ id, name, ...totalsOf(rows), actual: a ?? zero() });

  const clients = groupRows(eco.rows, (r) => r.clientId ?? "none", (r) => r.clientName).map((g) => ({
    ...row(g.key, g.label, g.rows, g.key === "none" ? undefined : act.byClient.get(g.key)),
    sites: groupRows(g.rows, (r) => r.siteId, (r) => r.siteName).map((sg) => row(sg.key, sg.label, sg.rows, act.bySite.get(sg.key))).sort((a, b) => b.revenue - a.revenue || b.cost - a.cost),
  })).sort((a, b) => b.revenue - a.revenue || b.cost - a.cost);
  const employees = groupRows(eco.rows, (r) => r.guardId, (r) => r.guardName).map((g) => row(g.key, g.label, g.rows, act.byGuard.get(g.key))).sort((a, b) => b.hours - a.hours);
  const trend = (period: "WEEK" | "MONTH") => {
    const groups = new Map(groupRows(eco.rows, (r) => bucketOf(r.date, period), () => "").map((g) => [g.key, g.rows]));
    return bucketsBetween(start, end, period).map((b) => ({ id: b, name: b, ...totalsOf(groups.get(b) ?? []) }));
  };

  return {
    start, end, tz: eco.tz,
    summary: { ...totalsOf(eco.rows), actual: act.total, hasInvoices: act.hasInvoices, hasPayRuns: act.hasPayRuns },
    clients,
    employees,
    weeks: trend("WEEK"),
    months: trend("MONTH"),
    unratedSites: eco.unratedSites,
    noPayRate: eco.noPayRate,
    unassigned: unassignedSummary(eco),
  };
}

