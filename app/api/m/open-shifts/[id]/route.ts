import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { jsonError, requireGuard } from "@/lib/api";
import { conflictGate } from "@/lib/server/conflicts";
import { logChanges } from "@/lib/server/shift-history";
import { closeOtherOffers, fillOpenShift, guardName, openShiftApprovalOn, visibleOpenShiftWhere } from "@/lib/server/self-service";

const schema = z.object({ action: z.enum(["claim", "withdraw"]) });

// Take an open shift (or ask to, when the company wants a manager to approve),
// or withdraw a request that hasn't been decided yet.
export async function POST(req: Request, { params }: { params: { id: string } }) {
  const auth = await requireGuard();
  if ("error" in auth) return auth.error;
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return jsonError("Something went wrong with that request. Refresh and try again.", 400);
  const { companyId, guardId } = auth;
  const now = new Date();

  if (parsed.data.action === "withdraw") {
    const r = await prisma.shiftOffer.updateMany({
      where: { companyId, shiftId: params.id, guardId, status: "CLAIMED" },
      data: { status: "WITHDRAWN", respondedAt: now },
    });
    if (!r.count) return jsonError("There's no request for this shift to withdraw.", 409);
    return NextResponse.json({ ok: true });
  }

  const shift = await prisma.shift.findFirst({ where: { AND: [{ id: params.id }, visibleOpenShiftWhere(companyId, guardId, now)] } });
  if (!shift) {
    const any = await prisma.shift.findFirst({ where: { id: params.id, roster: { companyId } }, select: { guardId: true } });
    if (any?.guardId) return jsonError("Someone else took this shift.", 409);
    return jsonError("This shift is no longer available.", 404);
  }

  // Re-check at claim time: the person's roster may have changed since the list loaded.
  const gate = await conflictGate(companyId, [{ id: shift.id, guardId, siteId: shift.siteId, start: shift.startAt, end: shift.endAt, breakMins: shift.breakMins }]);
  if (gate.error) return jsonError(`You can't take this shift. ${gate.error}`, 409);

  const name = await guardName(guardId);
  const actor = `${name} (staff app)`;

  if (await openShiftApprovalOn(companyId)) {
    const existing = await prisma.shiftOffer.findUnique({ where: { shiftId_guardId: { shiftId: shift.id, guardId } } });
    if (existing?.status === "CLAIMED") return jsonError("You've already asked for this shift. A manager will decide soon.", 409);
    await prisma.shiftOffer.upsert({
      where: { shiftId_guardId: { shiftId: shift.id, guardId } },
      create: { companyId, shiftId: shift.id, guardId, status: "CLAIMED", needsApproval: true, respondedAt: now },
      update: { status: "CLAIMED", needsApproval: true, respondedAt: now, decidedBy: null },
    });
    await logChanges(companyId, actor, [{ shiftId: shift.id, rosterId: shift.rosterId, action: "CLAIM", summary: `${name} asked to take this open shift`, after: { guardId, needsApproval: true } }]);
    return NextResponse.json({ status: "requested", warnings: gate.warnings });
  }

  if (!(await fillOpenShift(shift.id, guardId, now))) return jsonError("Someone else took this shift.", 409);
  await prisma.shiftOffer.upsert({
    where: { shiftId_guardId: { shiftId: shift.id, guardId } },
    create: { companyId, shiftId: shift.id, guardId, status: "APPROVED", needsApproval: false, respondedAt: now },
    update: { status: "APPROVED", needsApproval: false, respondedAt: now },
  });
  await closeOtherOffers(shift.id, guardId);
  await logChanges(companyId, actor, [{ shiftId: shift.id, rosterId: shift.rosterId, action: "CLAIM", summary: `${name} took this open shift`, before: { guardId: null }, after: { guardId } }]);
  return NextResponse.json({ status: "claimed", warnings: gate.warnings });
}
