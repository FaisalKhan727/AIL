import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { emitTimesheetsApproved } from "@/lib/server/platform-events";
import { jsonError, requireAdmin } from "@/lib/api";
import { actorName } from "@/lib/server/crud";
import { timesheetFlags } from "@/lib/payroll";
import { logChanges } from "@/lib/server/shift-history";

const schema = z.object({ ids: z.array(z.string().min(1)).min(1).max(2000), includeFlagged: z.boolean().optional() });

// Approve many timesheets at once. Ones already in a pay run are skipped, as
// are ones with an open time-correction request. Ones with flags (missed
// clock-out, late, early finish…) are skipped unless includeFlagged is set,
// so a bulk approval can't wave problems through unseen.
export async function POST(req: Request) {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return jsonError("validation", 400);
  const now = new Date();
  const rows = await prisma.shift.findMany({
    where: { id: { in: parsed.data.ids }, roster: { companyId: auth.companyId }, guardId: { not: null }, payRunId: null, tsStatus: { not: "APPROVED" } },
    select: { id: true, rosterId: true, startAt: true, endAt: true, clockInAt: true, clockOutAt: true, workedStart: true, workedEnd: true, breakMins: true, shortBreakWaived: true, adjustments: { where: { status: "PENDING" }, select: { id: true } } },
  });
  const skipped: { id: string; reason: string }[] = [];
  const ok: typeof rows = [];
  for (const r of rows) {
    if (r.adjustments.length) { skipped.push({ id: r.id, reason: "Time correction waiting in Requests" }); continue; }
    const flags = timesheetFlags(r, now, { shortBreakWaived: r.shortBreakWaived });
    if (flags.length && !parsed.data.includeFlagged) { skipped.push({ id: r.id, reason: flags.map((f) => f.label).join(", ") }); continue; }
    ok.push(r);
  }
  const who = actorName(auth);
  const res = ok.length
    ? await prisma.shift.updateMany({
        where: { id: { in: ok.map((r) => r.id) }, payRunId: null, tsStatus: { not: "APPROVED" } },
        data: { tsStatus: "APPROVED", tsApprovedAt: now, tsApprovedBy: who, status: "WORKED" },
      })
    : { count: 0 };
  await logChanges(auth.companyId, who, ok.map((r) => ({ action: "timesheet.approve", shiftId: r.id, rosterId: r.rosterId, summary: parsed.data.includeFlagged ? "Timesheet approved in bulk (flags reviewed)" : "Timesheet approved in bulk" })));
  await emitTimesheetsApproved(auth.companyId, ok.map((r) => r.id));
  return NextResponse.json({ approved: res.count, skipped });
}
