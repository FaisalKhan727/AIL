import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { jsonError, requireAdmin } from "@/lib/api";
import { actorName } from "@/lib/server/crud";
import { conflictGate } from "@/lib/server/conflicts";
import { logChanges } from "@/lib/server/shift-history";

const schema = z.object({ assignments: z.array(z.object({ shiftId: z.string().min(1), guardId: z.string().min(1) })).min(1).max(1000) });

/**
 * Apply reviewed suggestions. Each one is checked again against the live
 * roster (things may have changed since the suggestion) and only saved if
 * nothing blocks it and the shift is still open. Shifts aren't published:
 * the manager publishes the roster as usual, which notifies people.
 */
export async function POST(req: Request, { params }: { params: { id: string } }) {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return jsonError("validation", 400);
  const companyId = auth.companyId;
  const roster = await prisma.roster.findFirst({ where: { id: params.id, companyId }, select: { id: true } });
  if (!roster) return jsonError("not found", 404);

  const ids = parsed.data.assignments.map((a) => a.shiftId);
  const [shifts, guards] = await Promise.all([
    prisma.shift.findMany({ where: { id: { in: ids }, rosterId: roster.id }, select: { id: true, siteId: true, startAt: true, endAt: true, breakMins: true, guardId: true, claimedAt: true, subcontractorId: true, status: true, site: { select: { name: true } } } }),
    prisma.guard.findMany({ where: { companyId, id: { in: parsed.data.assignments.map((a) => a.guardId) } }, select: { id: true, firstName: true, lastName: true } }),
  ]);
  const shiftBy = new Map(shifts.map((s) => [s.id, s]));
  const nameBy = new Map(guards.map((g) => [g.id, `${g.firstName} ${g.lastName}`]));
  const who = actorName(auth);
  const applied: string[] = [];
  const skipped: { shiftId: string; reason: string }[] = [];
  for (const a of parsed.data.assignments) {
    const s = shiftBy.get(a.shiftId);
    if (!s || !nameBy.has(a.guardId)) { skipped.push({ shiftId: a.shiftId, reason: "Not found." }); continue; }
    if (s.guardId || s.claimedAt || s.subcontractorId || s.status === "CANCELLED") { skipped.push({ shiftId: s.id, reason: "No longer open." }); continue; }
    // Checked one at a time so each sees the ones already applied.
    const gate = await conflictGate(companyId, [{ id: s.id, guardId: a.guardId, siteId: s.siteId, start: s.startAt, end: s.endAt, breakMins: s.breakMins }]);
    if (gate.error) { skipped.push({ shiftId: s.id, reason: gate.error }); continue; }
    const r = await prisma.shift.updateMany({
      where: { id: s.id, guardId: null, claimedAt: null },
      data: { guardId: a.guardId, status: "PENDING", publishedAt: null, confirmedAt: null, rejectedAt: null, rejectionReason: null },
    });
    if (!r.count) { skipped.push({ shiftId: s.id, reason: "Someone took it a moment ago." }); continue; }
    applied.push(s.id);
    await logChanges(companyId, who, [{ shiftId: s.id, rosterId: roster.id, action: "ASSIGN", summary: `${nameBy.get(a.guardId)} assigned from a suggestion`, before: { guardId: null }, after: { guardId: a.guardId } }]);
  }
  return NextResponse.json({ applied: applied.length, skipped });
}
