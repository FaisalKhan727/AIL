import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { CATEGORIES, CATEGORY_LABEL, payTotals, type Category } from "@/lib/payroll";

export const payRunInclude = { lines: true, _count: { select: { shifts: true } } } satisfies Prisma.PayRunInclude;
type Row = Prisma.PayRunGetPayload<{ include: typeof payRunInclude }>;

const n = (d: Prisma.Decimal | number) => Number(d);
const round2 = (x: number) => Math.round(x * 100) / 100;

/** Pay run with per-guard summaries (hours, gross, super) and a breakdown by pay category. */
export async function serialisePayRun(run: Row) {
  const guardIds = Array.from(new Set(run.lines.map((l) => l.guardId)));
  const guards = await prisma.guard.findMany({
    where: { id: { in: guardIds } },
    select: { id: true, firstName: true, lastName: true, employmentType: true, payRate: true, payrollRef: true, externalEmployeeId: true },
  });
  const superRate = n(run.superRate);
  const linesBy = new Map<string, Row["lines"]>();
  for (const l of run.lines) { const x = linesBy.get(l.guardId); if (x) x.push(l); else linesBy.set(l.guardId, [l]); }
  const people = guards
    .map((g) => {
      const ls = (linesBy.get(g.id) ?? []).map((l) => ({ ...l, hours: n(l.hours), amount: n(l.amount), baseRate: n(l.baseRate), multiplier: n(l.multiplier) }));
      const byCat = new Map<string, { category: string; label: string; hours: number; multiplier: number; amount: number; unitRate: number | null }>();
      for (const l of ls) {
        const key = `${l.category}|${l.multiplier}|${l.category === "ADJUSTMENT" ? l.id : l.category === "ALLOWANCE" ? `${l.code}|${l.baseRate}` : ""}`;
        const label = l.category === "ADJUSTMENT" ? l.note || "Adjustment" : l.category === "ALLOWANCE" ? l.note || l.code || "Allowance" : CATEGORY_LABEL[l.category as Category];
        const e = byCat.get(key) ?? { category: l.category, label, hours: 0, multiplier: l.multiplier, amount: 0, unitRate: l.category === "ALLOWANCE" ? l.baseRate : null };
        e.hours = round2(e.hours + l.hours);
        e.amount = round2(e.amount + l.amount);
        byCat.set(key, e);
      }
      return {
        guardId: g.id,
        name: `${g.firstName} ${g.lastName}`,
        employmentType: g.employmentType,
        baseRate: ls.find((l) => l.category !== "ADJUSTMENT" && l.category !== "ALLOWANCE")?.baseRate ?? (g.payRate ? n(g.payRate) : 0),
        payrollRef: g.payrollRef,
        externalEmployeeId: g.externalEmployeeId,
        shifts: new Set(ls.filter((l) => l.shiftId).map((l) => l.shiftId)).size,
        allowances: round2(ls.filter((l) => l.category === "ALLOWANCE").reduce((t, l) => t + l.amount, 0)),
        ...payTotals(ls, superRate),
        // Award order, adjustments last.
        breakdown: Array.from(byCat.values()).sort((a, b) => CATEGORIES.indexOf(a.category as Category) - CATEGORIES.indexOf(b.category as Category)),
        adjustments: ls.filter((l) => l.category === "ADJUSTMENT").map((l) => ({ id: l.id, note: l.note, amount: l.amount, superable: l.superable })),
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
  const totals = people.reduce((t, p) => ({ hours: round2(t.hours + p.hours), gross: round2(t.gross + p.gross), super: round2(t.super + p.super) }), { hours: 0, gross: 0, super: 0 });
  return {
    id: run.id,
    number: run.number,
    status: run.status,
    periodStart: run.periodStart.toISOString().slice(0, 10),
    periodEnd: run.periodEnd.toISOString().slice(0, 10),
    payDate: run.payDate.toISOString().slice(0, 10),
    superRate,
    createdBy: run.createdBy,
    createdAt: run.createdAt,
    finalisedAt: run.finalisedAt,
    finalisedBy: run.finalisedBy,
    exportedAt: run.exportedAt,
    exportedTo: run.exportedTo,
    shiftCount: run._count.shifts,
    people,
    totals,
  };
}

/**
 * The pay run list: the same fields as serialisePayRun, with totals summed
 * per employee in the database instead of loading every line (a large
 * company's weekly run has 100k+ lines). `people` lists only who is paid;
 * open a run for the breakdown.
 */
export async function listPayRuns(companyId: string, take = 60) {
  const runs = await prisma.payRun.findMany({ where: { companyId }, orderBy: { number: "desc" }, take, include: { _count: { select: { shifts: true } } } });
  if (!runs.length) return [];
  const sums = await prisma.$queryRaw<{ payRunId: string; guardId: string; gross: Prisma.Decimal; ote: Prisma.Decimal; hours: Prisma.Decimal }[]>`
    SELECT "payRunId", "guardId",
      COALESCE(SUM(amount), 0) AS gross,
      COALESCE(SUM(amount) FILTER (WHERE superable), 0) AS ote,
      COALESCE(SUM(hours) FILTER (WHERE category <> 'ALLOWANCE'), 0) AS hours
    FROM "PayRunLine" WHERE "payRunId" IN (${Prisma.join(runs.map((r) => r.id))})
    GROUP BY "payRunId", "guardId"`;
  const byRun = new Map<string, typeof sums>();
  for (const s of sums) { const l = byRun.get(s.payRunId); if (l) l.push(s); else byRun.set(s.payRunId, [s]); }
  return runs.map((run) => {
    const superRate = n(run.superRate);
    // Rounded per employee, then added up, as serialisePayRun does.
    const people = (byRun.get(run.id) ?? []).map((s) => ({ guardId: s.guardId, gross: round2(n(s.gross)), super: round2((round2(n(s.ote)) * superRate) / 100), hours: round2(n(s.hours)) }));
    const totals = people.reduce((t, p) => ({ hours: round2(t.hours + p.hours), gross: round2(t.gross + p.gross), super: round2(t.super + p.super) }), { hours: 0, gross: 0, super: 0 });
    return {
      id: run.id, number: run.number, status: run.status,
      periodStart: run.periodStart.toISOString().slice(0, 10), periodEnd: run.periodEnd.toISOString().slice(0, 10), payDate: run.payDate.toISOString().slice(0, 10),
      superRate, createdBy: run.createdBy, createdAt: run.createdAt, finalisedAt: run.finalisedAt, finalisedBy: run.finalisedBy,
      exportedAt: run.exportedAt, exportedTo: run.exportedTo, shiftCount: run._count.shifts,
      people: people.map((p) => ({ guardId: p.guardId })),
      totals,
    };
  });
}
