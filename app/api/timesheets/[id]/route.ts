import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { emitTimesheetsApproved } from "@/lib/server/platform-events";
import { jsonError, requireAdmin } from "@/lib/api";
import { actorName } from "@/lib/server/crud";
import { getPaySettings, serialiseTimesheet, timesheetInclude } from "@/lib/server/payroll";
import { logChanges } from "@/lib/server/shift-history";
import { adminActor } from "@/lib/server/audit";
import { resetClientApproval } from "@/lib/server/client-timesheets";

const schema = z.object({
  action: z.enum(["approve", "dispute", "reopen", "edit", "allowances"]),
  claims: z.array(z.object({ code: z.string().trim().min(1).max(40), qty: z.coerce.number().positive().max(10_000) })).max(20).optional(),
  shortBreakWaived: z.boolean().optional(),
  start: z.string().datetime().optional(),
  end: z.string().datetime().optional(),
  breakMins: z.coerce.number().int().min(0).max(600).optional(),
  note: z.string().trim().max(300).optional(),
});

export async function PATCH(req: Request, { params }: { params: { id: string } }) {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return jsonError(parsed.error.issues[0]?.message || "validation", 400);
  const d = parsed.data;
  const s = await prisma.shift.findFirst({ where: { id: params.id, roster: { companyId: auth.companyId }, guardId: { not: null } } });
  if (!s) return jsonError("not found", 404);
  if (s.payRunId) return jsonError("This timesheet is in a pay run and can't be changed. Delete the draft pay run first.", 409);
  const who = actorName(auth);

  if (d.action === "edit") {
    const start = d.start ? new Date(d.start) : s.workedStart ?? s.startAt;
    const end = d.end ? new Date(d.end) : s.workedEnd ?? s.endAt;
    if (end <= start) return jsonError("The finish time must be after the start time.", 400);
    if (end.getTime() - start.getTime() > 24 * 3_600_000) return jsonError("A timesheet can't be longer than 24 hours.", 400);
    await prisma.shift.update({
      where: { id: s.id },
      data: {
        workedStart: start,
        workedEnd: end,
        breakMins: d.breakMins ?? s.breakMins,
        tsNote: d.note ?? s.tsNote,
        // An edit is a change to what's being paid: it needs approving again.
        tsStatus: "PENDING",
        tsApprovedAt: null,
        tsApprovedBy: null,
      },
    });
    await resetClientApproval(auth.companyId, [s.id], adminActor(auth), "the timesheet times were edited");
  } else if (d.action === "allowances") {
    // Allowance claims and the short-break waiver change pay, so like an
    // edit they need approving again.
    const { rules } = await getPaySettings(auth.companyId);
    const known = new Set(rules.allowances.map((a) => a.code));
    const claims = (d.claims ?? []).filter((c) => known.has(c.code));
    if (claims.length !== (d.claims ?? []).length) return jsonError("Unknown allowance. Check the allowances in Payroll → Pay rules.", 400);
    const merged = new Map<string, number>();
    for (const c of claims) merged.set(c.code, (merged.get(c.code) ?? 0) + c.qty);
    await prisma.shift.update({
      where: { id: s.id },
      data: {
        allowanceClaims: Array.from(merged, ([code, qty]) => ({ code, qty })),
        shortBreakWaived: d.shortBreakWaived ?? s.shortBreakWaived,
        ...(d.note !== undefined ? { tsNote: d.note } : {}),
        tsStatus: "PENDING",
        tsApprovedAt: null,
        tsApprovedBy: null,
      },
    });
  } else if (d.action === "approve") {
    await prisma.shift.update({
      where: { id: s.id },
      data: { tsStatus: "APPROVED", tsApprovedAt: new Date(), tsApprovedBy: who, status: "WORKED", ...(d.note ? { tsNote: d.note } : {}) },
    });
    await emitTimesheetsApproved(auth.companyId, [s.id]);
  } else if (d.action === "dispute") {
    if (!d.note || d.note.length < 3) return jsonError("Say what's wrong so it can be fixed.", 400);
    await prisma.shift.update({ where: { id: s.id }, data: { tsStatus: "DISPUTED", tsNote: d.note, tsApprovedAt: null, tsApprovedBy: null } });
  } else {
    await prisma.shift.update({ where: { id: s.id }, data: { tsStatus: "PENDING", tsApprovedAt: null, tsApprovedBy: null } });
  }
  const fresh = await prisma.shift.findUniqueOrThrow({ where: { id: s.id }, include: timesheetInclude });
  // Every timesheet decision and correction is kept with before and after
  // values; the clock-in and clock-out records themselves are never edited.
  const pick = (x: typeof s) => ({ workedStart: x.workedStart, workedEnd: x.workedEnd, breakMins: x.breakMins, tsStatus: x.tsStatus, tsNote: x.tsNote, allowanceClaims: x.allowanceClaims, shortBreakWaived: x.shortBreakWaived });
  const label: Record<typeof d.action, string> = { edit: "Timesheet times edited", allowances: "Timesheet allowances changed", approve: "Timesheet approved", dispute: "Timesheet disputed", reopen: "Timesheet reopened" };
  await logChanges(auth.companyId, who, [{ action: `timesheet.${d.action}`, shiftId: s.id, rosterId: s.rosterId, summary: `${label[d.action]}${d.note ? `: ${d.note}` : ""}`, before: pick(s), after: pick(fresh) }]);
  return NextResponse.json(serialiseTimesheet(fresh));
}
