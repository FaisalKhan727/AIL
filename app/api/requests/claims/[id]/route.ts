import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { jsonError, requireAdmin } from "@/lib/api";
import { actorName } from "@/lib/server/crud";
import { conflictGate } from "@/lib/server/conflicts";
import { logChanges } from "@/lib/server/shift-history";
import { trySms } from "@/lib/server/ops";
import { getPaySettings } from "@/lib/server/payroll";
import { closeOtherOffers, fillOpenShift } from "@/lib/server/self-service";
import { shiftLabel } from "@/lib/scheduling/self-service";

const schema = z.object({ action: z.enum(["approve", "decline"]) });

// Approve or decline an employee's request to take an open shift.
export async function POST(req: Request, { params }: { params: { id: string } }) {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return jsonError("Choose approve or decline.", 400);
  const companyId = auth.companyId;
  const now = new Date();

  const offer = await prisma.shiftOffer.findFirst({
    where: { id: params.id, companyId, status: "CLAIMED" },
    include: { shift: { select: { id: true, rosterId: true, siteId: true, startAt: true, endAt: true, breakMins: true, guardId: true, claimedAt: true, site: { select: { name: true } } } } },
  });
  if (!offer) return jsonError("This request has already been dealt with.", 409);
  const guard = await prisma.guard.findFirst({ where: { id: offer.guardId, companyId }, select: { id: true, firstName: true, lastName: true, phone: true } });
  if (!guard) return jsonError("This employee is no longer on file.", 409);
  const name = `${guard.firstName} ${guard.lastName}`;
  const { tz } = await getPaySettings(companyId);
  const label = `${offer.shift.site.name} ${shiftLabel(offer.shift.startAt, offer.shift.endAt, tz)}`;

  if (parsed.data.action === "decline") {
    await prisma.shiftOffer.update({ where: { id: offer.id }, data: { status: "DECLINED", decidedBy: actorName(auth) } });
    await trySms(guard.phone, `Your request for the open shift ${label} wasn't approved this time.`, guard.id);
    return NextResponse.json({ ok: true });
  }

  if (offer.shift.guardId || offer.shift.claimedAt) {
    await prisma.shiftOffer.update({ where: { id: offer.id }, data: { status: "EXPIRED" } });
    return jsonError("This shift has already been filled.", 409);
  }
  const gate = await conflictGate(companyId, [{ id: offer.shift.id, guardId: guard.id, siteId: offer.shift.siteId, start: offer.shift.startAt, end: offer.shift.endAt, breakMins: offer.shift.breakMins }]);
  if (gate.error) return jsonError(`${name} can't take this shift now. ${gate.error}`, 409);
  if (!(await fillOpenShift(offer.shift.id, guard.id, now))) {
    await prisma.shiftOffer.update({ where: { id: offer.id }, data: { status: "EXPIRED" } });
    return jsonError("This shift has already been filled.", 409);
  }
  await prisma.shiftOffer.update({ where: { id: offer.id }, data: { status: "APPROVED", decidedBy: actorName(auth) } });
  await closeOtherOffers(offer.shift.id, guard.id);
  await logChanges(companyId, actorName(auth), [{ shiftId: offer.shift.id, rosterId: offer.shift.rosterId, action: "CLAIM", summary: `Approved ${name}'s claim on this open shift`, before: { guardId: null }, after: { guardId: guard.id } }]);
  await trySms(guard.phone, `You've got the shift: ${label}. It's in your Vigilo app.`, guard.id);
  return NextResponse.json({ ok: true, warnings: gate.warnings });
}
