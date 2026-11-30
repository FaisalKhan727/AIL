import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { jsonError, requireGuard } from "@/lib/api";
import { conflictGate } from "@/lib/server/conflicts";
import { logChanges } from "@/lib/server/shift-history";
import { trySms } from "@/lib/server/ops";
import { getPaySettings } from "@/lib/server/payroll";
import { guardName } from "@/lib/server/self-service";
import { shiftLabel } from "@/lib/scheduling/self-service";

const schema = z.object({ action: z.enum(["accept", "decline", "cancel"]) });

// Accept or decline a swap someone asked me to take; cancel one I asked for.
export async function POST(req: Request, { params }: { params: { id: string } }) {
  const auth = await requireGuard();
  if ("error" in auth) return auth.error;
  const { companyId, guardId } = auth;
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return jsonError("Something went wrong with that request. Refresh and try again.", 400);
  const now = new Date();
  const action = parsed.data.action;

  if (action === "cancel") {
    const r = await prisma.shiftSwap.updateMany({
      where: { id: params.id, companyId, fromGuardId: guardId, status: { in: ["REQUESTED", "ACCEPTED"] } },
      data: { status: "CANCELLED", decidedAt: now },
    });
    if (!r.count) return jsonError("This request can't be cancelled any more.", 409);
    return NextResponse.json({ ok: true });
  }

  const swap = await prisma.shiftSwap.findFirst({
    where: { id: params.id, companyId, status: "REQUESTED", fromGuardId: { not: guardId }, OR: [{ toGuardId: guardId }, { toGuardId: null }] },
    include: { shift: { select: { id: true, rosterId: true, siteId: true, startAt: true, endAt: true, breakMins: true, guardId: true, site: { select: { name: true } } } } },
  });
  if (!swap) return jsonError("This swap request is no longer open.", 409);
  const from = await prisma.guard.findFirst({ where: { id: swap.fromGuardId, companyId }, select: { id: true, firstName: true, phone: true } });
  const me = await guardName(guardId);
  const { tz } = await getPaySettings(companyId);
  const label = `${swap.shift.site.name} ${shiftLabel(swap.shift.startAt, swap.shift.endAt, tz)}`;

  if (action === "decline") {
    if (swap.toGuardId !== guardId) return jsonError("This request is open to everyone, so there's nothing to decline.", 400);
    await prisma.shiftSwap.update({ where: { id: swap.id }, data: { status: "DECLINED", decidedAt: now } });
    if (from) await trySms(from.phone, `${me} can't take your shift ${label}. You can ask someone else in the Vigilo app.`, from.id);
    return NextResponse.json({ ok: true });
  }

  if (swap.shift.startAt <= now || swap.shift.guardId !== swap.fromGuardId) return jsonError("This shift has changed, so the swap can't go ahead.", 409);
  const gate = await conflictGate(companyId, [{ id: swap.shift.id, guardId, siteId: swap.shift.siteId, start: swap.shift.startAt, end: swap.shift.endAt, breakMins: swap.shift.breakMins }]);
  if (gate.error) return jsonError(`You can't take this shift. ${gate.error}`, 409);
  const r = await prisma.shiftSwap.updateMany({
    where: { id: swap.id, status: "REQUESTED", OR: [{ toGuardId: guardId }, { toGuardId: null }] },
    data: { status: "ACCEPTED", toGuardId: guardId, acceptedAt: now },
  });
  if (!r.count) return jsonError("Someone else accepted this swap first.", 409);
  await logChanges(companyId, `${me} (staff app)`, [{ shiftId: swap.shift.id, rosterId: swap.shift.rosterId, action: "SWAP", summary: `${me} accepted the swap; waiting for a manager` }]);
  if (from) await trySms(from.phone, `${me} will take your shift ${label}. A manager still needs to approve it, so keep it until you hear back.`, from.id);
  return NextResponse.json({ ok: true, warnings: gate.warnings });
}
