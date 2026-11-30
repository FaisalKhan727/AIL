// Loads what the conflict checks need for a batch of shifts (one query per
// table, not per shift) and runs them. Used by shift create, edit, move,
// copy, claim and publish, and by the schedule grid for its badges.

import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { byIds, shiftRows, sqlIn, sqlTime } from "@/lib/server/shift-rows";
import { checkShift, type Conflict, type EmployeeContext, type PlacedShift } from "@/lib/scheduling/conflicts";
import { getPaySettings } from "@/lib/server/payroll";
import { actualTimes } from "@/lib/server/payroll";

const DAY = 86_400_000;
const ymd = (d: Date) => d.toISOString().slice(0, 10);

/**
 * `independent`: the shifts are alternatives, not a batch being saved together
 * (e.g. every open shift one employee could pick up), so they aren't checked
 * against each other.
 */
export async function checkShifts(companyId: string, shifts: PlacedShift[], opts: { independent?: boolean } = {}): Promise<Conflict[][]> {
  if (!shifts.length) return [];
  const guardIds = Array.from(new Set(shifts.map((s) => s.guardId).filter((g): g is string => Boolean(g))));
  const siteIds = Array.from(new Set(shifts.map((s) => s.siteId)));
  const from = new Date(Math.min(...shifts.map((s) => s.start.getTime())) - 8 * DAY);
  const to = new Date(Math.max(...shifts.map((s) => s.end.getTime())) + 8 * DAY);
  const { ctx, siteBy, checkRules } = await loadCheckContext(companyId, guardIds, siteIds, from, to);

  // Shifts in the same batch also conflict with each other (e.g. a pasted
  // week), so each one sees the batch's other shifts for the same person.
  // Indexed by person and id once, so a whole roster stays linear.
  const batchBy = new Map<string, number[]>();
  const idCount = new Map<string, number>();
  shifts.forEach((o, j) => {
    if (o.guardId) { const l = batchBy.get(o.guardId); if (l) l.push(j); else batchBy.set(o.guardId, [j]); }
    if (o.id) idCount.set(o.id, (idCount.get(o.id) ?? 0) + 1);
  });
  const existingIds = new Map<string, Set<string>>();
  const idsOf = (emp: EmployeeContext) => {
    let set = existingIds.get(emp.id);
    if (!set) { set = new Set(emp.shifts.map((x) => x.id)); existingIds.set(emp.id, set); }
    return set;
  };
  return shifts.map((s, i) => {
    const emp = s.guardId ? ctx.get(s.guardId) ?? null : null;
    let withPeers: EmployeeContext | null = null;
    if (emp && opts.independent) withPeers = { ...emp, shifts: [...emp.shifts] };
    else if (emp) {
      const have = idsOf(emp);
      const batchPeers = (batchBy.get(s.guardId!) ?? [])
        .filter((j) => j !== i && !(shifts[j].id && have.has(shifts[j].id!)))
        .map((j) => { const o = shifts[j]; return { id: o.id ?? `batch-${j}`, start: o.start, end: o.end, breakMins: o.breakMins ?? 0, siteName: siteBy.get(o.siteId)?.name ?? "another site" }; });
      // Saved copies of other shifts in the batch are left out (the batch has their new times).
      const inBatchElsewhere = (id: string) => (idCount.get(id) ?? 0) - (s.id === id ? 1 : 0) > 0;
      withPeers = { ...emp, shifts: [...emp.shifts.filter((x) => !inBatchElsewhere(x.id)), ...batchPeers] };
    }
    const site = siteBy.get(s.siteId) ?? { name: "this site", requiredLicences: [] };
    return checkShift(s, withPeers, site, checkRules);
  });
}

/**
 * Gate for writes. Blocks stop the save, except licence blocks, which an
 * admin can override with a recorded reason (the existing compliance rule).
 * Warnings are returned so the UI can show them.
 */
export async function conflictGate(companyId: string, shifts: PlacedShift[], override?: string | null) {
  const results = await checkShifts(companyId, shifts);
  const blocking = results.flatMap((r) => r.filter((c) => c.severity === "block" && !(c.code === "LICENCE" && override)));
  const warnings = Array.from(new Set(results.flatMap((r) => r.filter((c) => c.severity === "warn").map((c) => c.message))));
  const licenceOverridden = Boolean(override) && results.some((r) => r.some((c) => c.code === "LICENCE" && c.severity === "block"));
  return {
    error: blocking.length ? Array.from(new Set(blocking.map((c) => c.message))).join(" ") : null,
    needsOverride: blocking.length > 0 && blocking.every((c) => c.code === "LICENCE"),
    warnings,
    licenceOverridden,
    results,
  };
}

/**
 * Everything the pure conflict checks need for these employees and sites
 * around [from, to]: their other shifts, licences, availability and leave,
 * the sites' licence requirements, and the company's rules.
 */
export async function loadCheckContext(companyId: string, guardIds: string[], siteIds: string[], from: Date, to: Date) {
  const { rules, tz } = await getPaySettings(companyId);
  const block = await prisma.setting.findUnique({ where: { companyId_key: { companyId, key: "compliance_block" } } });

  const [guards, existing, licences, availability, leave, sites] = await Promise.all([
    prisma.guard.findMany({ where: { companyId, id: { in: guardIds } }, select: { id: true, firstName: true, lastName: true, active: true, maxWeeklyHours: true } }),
    // Plain rows and the location names separately (lib/server/shift-rows.ts): a
    // whole company's fortnight can be 100k shifts.
    shiftRows(
      ["id", "guardId", "siteId", "startAt", "endAt", "workedStart", "workedEnd", "clockOutAt", "breakMins"] as const,
      Prisma.sql`s."companyId" = ${companyId} AND ${sqlIn(Prisma.sql`s."guardId"`, guardIds)} AND s.status NOT IN ('CANCELLED', 'REJECTED') AND s."startAt" < ${sqlTime(to)} AND s."endAt" > ${sqlTime(from)}`,
    ).then(async (rows) => {
      const names = await byIds(rows.map((r) => r.siteId), (ids) => prisma.site.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } }));
      return rows.map((r) => ({ ...r, site: { name: names.get(r.siteId)?.name ?? "" } }));
    }),
    prisma.licence.findMany({ where: { companyId, guardId: { in: guardIds } }, select: { guardId: true, type: true, expiryDate: true, verification: true } }),
    prisma.availability.findMany({ where: { companyId, guardId: { in: guardIds } } }),
    prisma.leaveRequest.findMany({ where: { companyId, guardId: { in: guardIds }, status: { in: ["APPROVED", "PENDING"] }, endDate: { gte: new Date(ymd(from)) }, startDate: { lte: to } } }),
    prisma.site.findMany({ where: { companyId, id: { in: siteIds } }, select: { id: true, name: true, requiredLicences: true } }),
  ]);

  // Grouped once, so this stays linear for large workforces.
  const group = <T extends { guardId: string | null }>(rows: T[]) => {
    const m = new Map<string, T[]>();
    for (const r of rows) if (r.guardId) { const l = m.get(r.guardId); if (l) l.push(r); else m.set(r.guardId, [r]); }
    return m;
  };
  const shiftsBy = group(existing), licencesBy = group(licences), availBy = group(availability), leaveBy = group(leave);
  const ctx = new Map<string, EmployeeContext>();
  for (const g of guards) {
    ctx.set(g.id, {
      id: g.id,
      name: `${g.firstName} ${g.lastName}`,
      active: g.active,
      maxWeeklyHours: g.maxWeeklyHours,
      shifts: (shiftsBy.get(g.id) ?? []).map((s) => { const t = actualTimes(s); return { id: s.id, start: t.start, end: t.end, breakMins: s.breakMins, siteName: s.site.name }; }),
      licences: licencesBy.get(g.id) ?? [],
      availability: (availBy.get(g.id) ?? []).map((a) => ({ kind: a.kind, dayOfWeek: a.dayOfWeek, date: a.date ? ymd(a.date) : null, startTime: a.startTime, endTime: a.endTime })),
      leave: (leaveBy.get(g.id) ?? []).map((l) => ({ status: l.status, type: l.type, startDate: ymd(l.startDate), endDate: ymd(l.endDate) })),
    });
  }
  const siteBy = new Map(sites.map((s) => [s.id, s]));
  const checkRules = { minBreakHours: rules.minBreakHours, weeklyOtHours: rules.weeklyOtHours, complianceBlock: block?.value === "true", tz };
  return { ctx, siteBy, checkRules };
}
