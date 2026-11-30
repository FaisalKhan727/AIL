import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { jsonError, requireAdmin } from "@/lib/api";
import { actorName } from "@/lib/server/crud";
import { conflictGate } from "@/lib/server/conflicts";
import { logChanges } from "@/lib/server/shift-history";
import { trySms } from "@/lib/server/ops";
import { getPaySettings } from "@/lib/server/payroll";
import { shiftLabel } from "@/lib/scheduling/self-service";

const schema = z.object({ action: z.enum(["approve", "decline"]) });

// A manager approves (reassigns the shift) or declines a swap.
export async function POST(req: Request, { params }: { params: { id: string } }) {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return jsonError("Choose approve or decline.", 400);
  const companyId = auth.companyId;
  const now = new Date();

  const swap = await prisma.shiftSwap.findFirst({
    where: { id: params.id, companyId, status: { in: ["REQUESTED", "ACCEPTED"] } },
    include: { shift: { select: { id: true, rosterId: true, siteId: true, startAt: true, endAt: true, breakMins: true, guardId: true, site: { select: { name: true } } } } },
  });
  if (!swap) return jsonError("This swap has already been dealt with.", 409);
  const ids = [swap.fromGuardId, swap.toGuardId].filter((x): x is string => Boolean(x));
  const people = await prisma.guard.findMany({ where: { companyId, id: { in: ids } }, select: { id: true, firstName: true, lastName: true, phone: true } });
  const from = people.find((g) => g.id === swap.fromGuardId);
  const to = people.find((g) => g.id === swap.toGuardId);
  const { tz } = await getPaySettings(companyId);
  const label = `${swap.shift.site.name} ${shiftLabel(swap.shift.startAt, swap.shift.endAt, tz)}`;

  if (parsed.data.action === "decline") {
    await prisma.shiftSwap.update({ where: { id: swap.id }, data: { status: "DECLINED", decidedAt: now, decidedBy: actorName(auth) } });
    if (from) await trySms(from.phone, `Your swap for ${label} wasn't approved, so the shift is still yours.`, from.id);
    if (to) await trySms(to.phone, `The swap for ${label} wasn't approved. You're not on that shift.`, to.id);
    return NextResponse.json({ ok: true });
  }

  if (swap.status !== "ACCEPTED" || !to) return jsonError("No one has accepted this swap yet.", 409);
  if (swap.shift.startAt <= now) return jsonError("This shift has already started.", 409);
  const gate = await conflictGate(companyId, [{ id: swap.shift.id, guardId: to.id, siteId: swap.shift.siteId, start: swap.shift.startAt, end: swap.shift.endAt, breakMins: swap.shift.breakMins }]);
  if (gate.error) return jsonError(`${to.firstName} ${to.lastName} can't take this shift now. ${gate.error}`, 409);

  // Reassign only if the shift is still the requester's and hasn't been worked.
  const moved = await prisma.shift.updateMany({
    where: { id: swap.shift.id, guardId: swap.fromGuardId, clockInAt: null, payRunId: null },
    data: { guardId: to.id, status: "CONFIRMED", confirmedAt: now, publishedAt: now, rejectedAt: null, rejectionReason: null },
  });
  if (!moved.count) return jsonError("This shift has changed since the swap was asked for, so it can't be swapped. Decline it and reassign the shift on the schedule.", 409);
  await prisma.shiftSwap.update({ where: { id: swap.id }, data: { status: "APPROVED", decidedAt: now, decidedBy: actorName(auth) } });
  const fromName = from ? `${from.firstName} ${from.lastName}` : "the employee";
  await logChanges(companyId, actorName(auth), [{
    shiftId: swap.shift.id, rosterId: swap.shift.rosterId, action: "SWAP",
    summary: `Swap approved: ${fromName} to ${to.firstName} ${to.lastName}`,
    before: { guardId: swap.fromGuardId }, after: { guardId: to.id },
  }]);
  if (from) await trySms(from.phone, `Your swap is approved: ${to.firstName} is now working ${label}.`, from.id);
  await trySms(to.phone, `Swap approved: you're now working ${label}. It's in your Vigilo app.`, to.id);
  return NextResponse.json({ ok: true, warnings: gate.warnings });
}
