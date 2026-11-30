import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireSubcontractor } from "@/lib/api";
import { actualTimes } from "@/lib/server/payroll";

const DAY = 86_400_000;

// Timesheets for the subcontractor's own employees: rostered and worked
// times, paid hours and approval status, for checking against their invoice.
export async function GET(req: Request) {
  const auth = await requireSubcontractor();
  if ("error" in auth) return auth.error;
  const sp = new URL(req.url).searchParams;
  const to = sp.get("to") ? new Date(sp.get("to")!) : new Date();
  const from = sp.get("from") ? new Date(sp.get("from")!) : new Date(to.getTime() - 14 * DAY);
  const rows = await prisma.shift.findMany({
    where: { companyId: auth.companyId, guard: { subcontractorId: auth.subcontractorId }, startAt: { gte: from, lt: to }, status: { in: ["CONFIRMED", "WORKED"] } },
    select: { id: true, startAt: true, endAt: true, workedStart: true, workedEnd: true, clockInAt: true, clockOutAt: true, breakMins: true, tsStatus: true, tsNote: true, guard: { select: { id: true, firstName: true, lastName: true } }, site: { select: { name: true } } },
    orderBy: { startAt: "asc" },
    take: 2000,
  });
  return NextResponse.json({
    from, to,
    timesheets: rows.map((r) => {
      const t = actualTimes(r);
      const hours = Math.max(0, (t.end.getTime() - t.start.getTime()) / 3_600_000 - r.breakMins / 60);
      return {
        id: r.id, employee: `${r.guard!.firstName} ${r.guard!.lastName}`, guardId: r.guard!.id, site: r.site.name,
        rosteredStart: r.startAt, rosteredEnd: r.endAt, clockIn: r.clockInAt, clockOut: r.clockOutAt, start: t.start, end: t.end,
        breakMins: r.breakMins, hours: Math.round(hours * 100) / 100, status: r.tsStatus, note: r.tsNote,
      };
    }),
  });
}
