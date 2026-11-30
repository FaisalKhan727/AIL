// Loads what the recommendation engine needs (one query per table) and runs
// it. Used by "Suggest staff" on the schedule and by the cover flow.
import { prisma } from "@/lib/prisma";
import { loadCheckContext } from "@/lib/server/conflicts";
import { recommend, type OpenShift, type Person } from "@/lib/scheduling/recommend";

const DAY = 86_400_000;

export async function suggestForShifts(companyId: string, shifts: OpenShift[], opts: { alternatives?: number; exclude?: string[] } = {}) {
  if (!shifts.length) return { suggestions: [], unfilled: [] };
  const guards = await prisma.guard.findMany({
    where: { companyId, active: true, ...(opts.exclude?.length ? { NOT: { id: { in: opts.exclude } } } : {}) },
    select: { id: true, payRate: true },
  });
  const ids = guards.map((g) => g.id);
  const siteIds = Array.from(new Set(shifts.map((s) => s.siteId)));
  const from = new Date(Math.min(...shifts.map((s) => s.start.getTime())) - 8 * DAY);
  const to = new Date(Math.max(...shifts.map((s) => s.end.getTime())) + 8 * DAY);
  const now = new Date();
  const [{ ctx, siteBy, checkRules }, history] = await Promise.all([
    loadCheckContext(companyId, ids, siteIds, from, to),
    prisma.shift.groupBy({
      by: ["guardId", "siteId"],
      where: { companyId, guardId: { in: ids }, siteId: { in: siteIds }, status: { notIn: ["CANCELLED", "REJECTED"] }, startAt: { gte: new Date(now.getTime() - 60 * DAY), lte: now } },
      _count: { _all: true },
    }),
  ]);
  const siteShifts = new Map<string, Record<string, number>>();
  for (const h of history) if (h.guardId) siteShifts.set(h.guardId, { ...siteShifts.get(h.guardId), [h.siteId]: h._count._all });
  const people: Person[] = guards.flatMap((g) => {
    const c = ctx.get(g.id);
    return c ? [{ ctx: c, payRate: g.payRate ? Number(g.payRate) : null, siteShifts: siteShifts.get(g.id) ?? {} }] : [];
  });
  return recommend(shifts, people, siteBy, checkRules, { alternatives: opts.alternatives });
}

/** Open shifts in a roster that the company fills itself (not subcontractor-allocated, not started). */
export async function openShiftsForRoster(companyId: string, rosterId: string, shiftIds?: string[]) {
  return prisma.shift.findMany({
    where: {
      rosterId, roster: { companyId }, guardId: null, subcontractorId: null, claimedAt: null,
      status: { not: "CANCELLED" }, startAt: { gt: new Date() },
      ...(shiftIds ? { id: { in: shiftIds } } : {}),
    },
    select: { id: true, siteId: true, startAt: true, endAt: true, breakMins: true, site: { select: { name: true } } },
    orderBy: { startAt: "asc" },
    take: 1000,
  });
}
