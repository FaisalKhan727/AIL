import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireSubcontractor } from "@/lib/api";
import { checkShifts } from "@/lib/server/conflicts";

const DAY = 86_400_000;

// Shifts allocated to the subcontractor's company, and any shifts their own
// employees are rostered on, from a week ago to six weeks ahead (or ?from/?to).
export async function GET(req: Request) {
  const auth = await requireSubcontractor();
  if ("error" in auth) return auth.error;
  const sp = new URL(req.url).searchParams;
  const from = sp.get("from") ? new Date(sp.get("from")!) : new Date(Date.now() - 7 * DAY);
  const to = sp.get("to") ? new Date(sp.get("to")!) : new Date(Date.now() + 42 * DAY);
  const [shifts, employees] = await Promise.all([
    prisma.shift.findMany({
      where: {
        companyId: auth.companyId,
        status: { notIn: ["CANCELLED"] },
        startAt: { gte: from, lt: to },
        OR: [{ subcontractorId: auth.subcontractorId }, { guard: { subcontractorId: auth.subcontractorId } }],
      },
      select: { id: true, guardId: true, siteId: true, startAt: true, endAt: true, breakMins: true, role: true, notes: true, status: true, publishedAt: true, clockInAt: true, payRunId: true, tsStatus: true, subcontractorId: true, site: { select: { name: true, address: true } } },
      orderBy: { startAt: "asc" },
      take: 1000,
    }),
    prisma.guard.findMany({ where: { companyId: auth.companyId, subcontractorId: auth.subcontractorId, active: true }, select: { id: true, firstName: true, lastName: true, phone: true }, orderBy: { firstName: "asc" } }),
  ]);
  const mine = new Set(employees.map((e) => e.id));
  const issues = await checkShifts(auth.companyId, shifts.map((s) => ({ id: s.id, guardId: s.guardId && mine.has(s.guardId) ? s.guardId : null, siteId: s.siteId, start: s.startAt, end: s.endAt, breakMins: s.breakMins })));
  return NextResponse.json({
    employees: employees.map((e) => ({ id: e.id, name: `${e.firstName} ${e.lastName}`, phone: e.phone })),
    shifts: shifts.map((s, i) => ({
      id: s.id, site: s.site.name, address: s.site.address, start: s.startAt, end: s.endAt, breakMins: s.breakMins, role: s.role, notes: s.notes,
      // Only their own people are named; anyone else shows as another company's.
      guardId: s.guardId && mine.has(s.guardId) ? s.guardId : null,
      assignedElsewhere: Boolean(s.guardId && !mine.has(s.guardId)),
      allocated: s.subcontractorId === auth.subcontractorId,
      status: s.status, published: Boolean(s.publishedAt),
      locked: Boolean(s.clockInAt || s.payRunId || s.tsStatus === "APPROVED"),
      issues: issues[i],
    })),
  });
}
