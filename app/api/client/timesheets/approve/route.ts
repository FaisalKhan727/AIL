import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { jsonError } from "@/lib/api";
import { NOT_DELIVERABLE } from "@/lib/client-portal";
import { approvable, mondayOf, nextApproval, weekBounds } from "@/lib/client-timesheets";
import { audit } from "@/lib/server/audit";
import { guarded, portalScope, requireClientSection } from "@/lib/server/client-portal";
import { clientShiftSelect, currentClientStatus } from "@/lib/server/client-timesheets";

const schema = z.object({
  shiftIds: z.array(z.string().min(1).max(40)).min(1).max(500).optional(),
  /** "Approve all": every shift in the week (any day of it) that's worked and waiting. */
  week: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  name: z.string().trim().min(2, "Type your name to approve.").max(80),
}).refine((d) => Boolean(d.shiftIds) !== Boolean(d.week), { message: "Choose shifts, or a week to approve all." });

/**
 * The client approves worked shifts at their locations, signing with their
 * typed name. Only shifts that are over and waiting are approved; ones with
 * an open adjustment request or already approved are left alone.
 */
export async function POST(req: Request) {
  const auth = await requireClientSection("timesheets");
  if ("error" in auth) return auth.error;
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return jsonError(parsed.error.issues[0]?.message || "Check the form and try again.", 400);
  const d = parsed.data;
  return guarded(async () => {
    const scope = await portalScope(auth);
    const now = new Date();
    const base = { companyId: auth.companyId, siteId: { in: scope.siteIds }, guardId: { not: null }, status: { notIn: [...NOT_DELIVERABLE, "NO_SHOW"] } };
    let where;
    if (d.week) {
      const { from, to } = weekBounds(mondayOf(d.week), scope.tz);
      where = { ...base, startAt: { gte: from, lt: to }, endAt: { lte: now } };
    } else {
      where = { ...base, id: { in: Array.from(new Set(d.shiftIds)) } };
    }
    const shifts = await prisma.shift.findMany({ where, select: clientShiftSelect, take: 3000 });
    // Another client's (or company's) shift is simply not found.
    if (d.shiftIds && shifts.length !== new Set(d.shiftIds).size) return jsonError("not found", 404);

    const skipped: { id: string; reason: string }[] = [];
    const approved: string[] = [];
    for (const s of shifts) {
      if (!approvable(s, now)) { skipped.push({ id: s.id, reason: "Not finished yet" }); continue; }
      const next = nextApproval(currentClientStatus(s), "approve");
      if ("error" in next) { skipped.push({ id: s.id, reason: next.error }); continue; }
      const data = {
        status: next.status, approvedAt: now, approvedByClientUserId: auth.userId, approvedByName: d.name,
        approvedStart: s.workedStart, approvedEnd: s.workedEnd, approvedBreakMins: s.breakMins,
      };
      // Guarded write: only a row still waiting (or stale) is changed, so two approvals can't both count.
      const done = s.clientApproval
        ? (await prisma.clientShiftApproval.updateMany({ where: { shiftId: s.id, companyId: auth.companyId, status: s.clientApproval.status }, data })).count
        : await prisma.clientShiftApproval.create({ data: { companyId: auth.companyId, clientId: auth.clientId, shiftId: s.id, ...data } }).then(() => 1, () => 0);
      if (done) approved.push(s.id); else skipped.push({ id: s.id, reason: "Changed a moment ago. Reload and try again." });
    }
    if (d.shiftIds && d.shiftIds.length === 1 && !approved.length) return jsonError(skipped[0]?.reason ?? "This shift can't be approved.", 409);
    if (approved.length) {
      await audit({
        companyId: auth.companyId, actorType: "CLIENT", actorId: auth.userId, actorName: auth.name,
        action: "client_timesheet.approved", targetType: "SHIFT", targetId: approved.length === 1 ? approved[0] : null,
        summary: `${scope.client.name} approved ${approved.length} shift${approved.length === 1 ? "" : "s"}${d.week ? ` (all for the week of ${mondayOf(d.week)})` : ""}, signed "${d.name}"`,
        meta: { clientId: auth.clientId, shiftIds: approved.slice(0, 200), typedName: d.name },
      });
    }
    return NextResponse.json({ approved: approved.length, skipped });
  });
}
