// Budgets per client, location or the whole company for a month or week,
// compared with actual to date and the forecast (actual plus what's rostered
// for the rest of the period) from the profitability engine.

import type { Budget } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { compareBudget, daysBetween, localDate, periodRange, shiftPeriodStart, totalsOf, type BudgetFigures, type Period, type ShiftRow } from "@/lib/profitability";
import { shiftEconomics, unassignedSummary, type Economics } from "@/lib/server/profitability";

export const SCOPES = ["COMPANY", "CLIENT", "SITE"] as const;
export type Scope = (typeof SCOPES)[number];

export class BudgetError extends Error {
  constructor(message: string, public status = 400) { super(message); }
}

const dateOnly = (ymd: string) => new Date(`${ymd}T00:00:00.000Z`);
const n = (d: unknown) => (d === null || d === undefined ? null : Number(d));

export function figures(b: Pick<Budget, "hours" | "labourCost" | "revenue" | "marginPct"> | null | undefined): BudgetFigures | null {
  if (!b) return null;
  return { hours: n(b.hours), labourCost: n(b.labourCost), revenue: n(b.revenue), marginPct: n(b.marginPct) };
}

export function serialiseBudget(b: Budget) {
  return { id: b.id, scope: b.scope, scopeId: b.scopeId, period: b.period, periodStart: b.periodStart.toISOString().slice(0, 10), ...figures(b)!, notes: b.notes, createdBy: b.createdBy, updatedAt: b.updatedAt };
}

const keyOf = (scope: string, scopeId: string | null) => `${scope}|${scopeId ?? ""}`;

/** Budget vs actual and forecast for every client and location (and the company) in one period. */
export async function budgetReport(companyId: string, period: Period, periodStart: string, now: Date = new Date()) {
  const range = periodRange(period, periodStart);
  const [eco, budgets, prevCount, clients, sites] = await Promise.all([
    shiftEconomics(companyId, range.start, range.end, now),
    prisma.budget.findMany({ where: { companyId, period, periodStart: dateOnly(range.start) } }),
    prisma.budget.count({ where: { companyId, period, periodStart: dateOnly(shiftPeriodStart(period, range.start, -1)) } }),
    prisma.client.findMany({ where: { companyId }, select: { id: true, name: true, active: true }, orderBy: { name: "asc" } }),
    prisma.site.findMany({ where: { companyId }, select: { id: true, name: true, active: true, clientId: true }, orderBy: { name: "asc" } }),
  ]);
  const byKey = new Map(budgets.map((b) => [keyOf(b.scope, b.scopeId), b]));
  const line = (scope: Scope, id: string | null, name: string, rows: ShiftRow[]) => {
    const b = byKey.get(keyOf(scope, id));
    return { scope, scopeId: id, name, budgetId: b?.id ?? null, notes: b?.notes ?? "", ...compareBudget(figures(b), totalsOf(rows.filter((r) => r.started)), totalsOf(rows)) };
  };
  const rowsBySite = new Map<string, ShiftRow[]>();
  for (const r of eco.rows) { const l = rowsBySite.get(r.siteId); if (l) l.push(r); else rowsBySite.set(r.siteId, [r]); }

  const keep = (active: boolean, scope: Scope, id: string, rows: ShiftRow[]) => active || rows.length > 0 || byKey.has(keyOf(scope, id));
  const clientLines = clients.map((c) => {
    const siteLines = sites.filter((s) => s.clientId === c.id)
      .map((s) => ({ s, rows: rowsBySite.get(s.id) ?? [] }))
      .filter(({ s, rows }) => keep(s.active, "SITE", s.id, rows))
      .map(({ s, rows }) => line("SITE", s.id, s.name, rows));
    const rows = eco.rows.filter((r) => r.clientId === c.id);
    return { client: c, rows, line: { ...line("CLIENT", c.id, c.name, rows), sites: siteLines } };
  }).filter(({ client, rows }) => keep(client.active, "CLIENT", client.id, rows)).map((x) => x.line);
  const unattached = sites.filter((s) => !s.clientId).map((s) => ({ s, rows: rowsBySite.get(s.id) ?? [] }))
    .filter(({ s, rows }) => keep(s.active, "SITE", s.id, rows)).map(({ s, rows }) => line("SITE", s.id, s.name, rows));

  const today = localDate(now, eco.tz);
  const days = daysBetween(range.start, range.end) + 1;
  const elapsed = today < range.start ? 0 : today > range.end ? days : daysBetween(range.start, today);
  return {
    period,
    start: range.start,
    end: range.end,
    today,
    days,
    daysElapsed: elapsed,
    company: line("COMPANY", null, "Whole company", eco.rows),
    clients: clientLines,
    unattachedSites: unattached,
    unassigned: unassignedSummary(eco),
    noPayRate: eco.noPayRate,
    unratedSites: eco.unratedSites,
    previousHasBudgets: prevCount > 0,
  };
}

export interface BudgetInput {
  scope: Scope;
  scopeId: string | null;
  period: Period;
  periodStart: string;
  hours: number | null;
  labourCost: number | null;
  revenue: number | null;
  marginPct: number | null;
  notes: string;
}

async function checkScope(companyId: string, scope: Scope, scopeId: string | null) {
  if (scope === "COMPANY") { if (scopeId) throw new BudgetError("A company budget has no client or location."); return; }
  if (!scopeId) throw new BudgetError(`Choose a ${scope === "CLIENT" ? "client" : "location"}.`);
  const found = scope === "CLIENT"
    ? await prisma.client.count({ where: { id: scopeId, companyId } })
    : await prisma.site.count({ where: { id: scopeId, companyId } });
  if (!found) throw new BudgetError(`That ${scope === "CLIENT" ? "client" : "location"} doesn't belong to this company.`, 404);
}

/**
 * Create or replace the budget for one scope and period. A budget with no
 * figures and no notes is removed, so clearing the boxes clears it.
 */
export async function saveBudget(companyId: string, createdBy: string, d: BudgetInput) {
  await checkScope(companyId, d.scope, d.scopeId);
  const periodStart = dateOnly(periodRange(d.period, d.periodStart).start);
  const where = { companyId, scope: d.scope, scopeId: d.scope === "COMPANY" ? null : d.scopeId, period: d.period, periodStart };
  const empty = d.hours === null && d.labourCost === null && d.revenue === null && d.marginPct === null && !d.notes.trim();
  const existing = await prisma.budget.findFirst({ where });
  const data = { hours: d.hours, labourCost: d.labourCost, revenue: d.revenue, marginPct: d.marginPct, notes: d.notes.trim() };
  if (empty) {
    if (existing) await prisma.budget.delete({ where: { id: existing.id } });
    return null;
  }
  if (existing) return prisma.budget.update({ where: { id: existing.id }, data });
  return prisma.budget.create({ data: { ...where, ...data, createdBy } });
}

export async function deleteBudget(companyId: string, id: string) {
  const r = await prisma.budget.deleteMany({ where: { id, companyId } });
  if (!r.count) throw new BudgetError("budget not found", 404);
}

/**
 * "Same as last period": copy the previous period's budgets into this one,
 * leaving any already set here alone. Returns how many were copied.
 */
export async function copyForward(companyId: string, createdBy: string, period: Period, toStart: string) {
  const to = periodRange(period, toStart).start;
  const from = shiftPeriodStart(period, to, -1);
  const [src, existing] = await Promise.all([
    prisma.budget.findMany({ where: { companyId, period, periodStart: dateOnly(from) } }),
    prisma.budget.findMany({ where: { companyId, period, periodStart: dateOnly(to) }, select: { scope: true, scopeId: true } }),
  ]);
  const have = new Set(existing.map((b) => keyOf(b.scope, b.scopeId)));
  const todo = src.filter((b) => !have.has(keyOf(b.scope, b.scopeId)));
  if (todo.length) {
    await prisma.budget.createMany({
      data: todo.map((b) => ({ companyId, scope: b.scope, scopeId: b.scopeId, period, periodStart: dateOnly(to), hours: b.hours, labourCost: b.labourCost, revenue: b.revenue, marginPct: b.marginPct, notes: b.notes, createdBy })),
      skipDuplicates: true,
    });
  }
  return { copied: todo.length, skipped: src.length - todo.length, from };
}

/**
 * Monthly labour budgets the forecast goes over, from an Economics that
 * covers the month (only shift rows dated in it are counted).
 */
export async function overBudget(companyId: string, monthStart: string, eco: Economics) {
  const budgets = await prisma.budget.findMany({ where: { companyId, period: "MONTH", periodStart: dateOnly(monthStart), labourCost: { not: null } } });
  if (!budgets.length) return [];
  const { start, end } = periodRange("MONTH", monthStart);
  const rows = eco.rows.filter((r) => r.date >= start && r.date <= end);
  const names = new Map<string, string>();
  for (const r of rows) { if (r.clientId) names.set(r.clientId, r.clientName); names.set(r.siteId, r.siteName); }
  const missing = budgets.filter((b) => b.scopeId && !names.has(b.scopeId)).map((b) => b.scopeId!);
  if (missing.length) {
    const [cs, ss] = await Promise.all([
      prisma.client.findMany({ where: { companyId, id: { in: missing } }, select: { id: true, name: true } }),
      prisma.site.findMany({ where: { companyId, id: { in: missing } }, select: { id: true, name: true } }),
    ]);
    for (const x of [...cs, ...ss]) names.set(x.id, x.name);
  }
  const out: { scope: string; scopeId: string | null; name: string; budget: number; forecast: number }[] = [];
  for (const b of budgets) {
    const scoped = b.scope === "COMPANY" ? rows : rows.filter((r) => (b.scope === "CLIENT" ? r.clientId : r.siteId) === b.scopeId);
    const forecast = totalsOf(scoped).cost;
    const budget = Number(b.labourCost);
    if (budget > 0 && forecast > budget) out.push({ scope: b.scope, scopeId: b.scopeId, name: b.scope === "COMPANY" ? "Whole company" : names.get(b.scopeId ?? "") ?? "Unknown", budget, forecast });
  }
  return out.sort((a, b) => b.forecast / b.budget - a.forecast / a.budget);
}
