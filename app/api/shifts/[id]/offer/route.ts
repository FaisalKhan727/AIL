import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { jsonError, requireAdmin } from "@/lib/api";
import { actorName } from "@/lib/server/crud";
import { logChanges } from "@/lib/server/shift-history";
import { trySms } from "@/lib/server/ops";
import { getPaySettings } from "@/lib/server/payroll";
import { shiftCandidates } from "@/lib/server/self-service";
import { shiftLabel } from "@/lib/scheduling/self-service";

const schema = z.object({ guardIds: z.array(z.string().min(1).max(64)).max(500).optional() }).nullish();

/**
 * Offer an open shift to everyone eligible (or to the given employees, if
 * they're eligible): records an OFFERED ShiftOffer for each and texts them.
 * Anyone already offered, or with a claim in, isn't texted again.
 */
export async function POST(req: Request, { params }: { params: { id: string } }) {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  const raw = await req.text();
  const parsed = schema.safeParse(raw ? (() => { try { return JSON.parse(raw); } catch { return undefined; } })() : null);
  if (!parsed.success) return jsonError("Send an optional list of guardIds.", 400);
  const guardIds = parsed.data?.guardIds;

  const shift = await prisma.shift.findFirst({
    where: { id: params.id, roster: { companyId: auth.companyId } },
    select: { id: true, rosterId: true, siteId: true, startAt: true, endAt: true, breakMins: true, guardId: true, claimedAt: true, status: true, site: { select: { name: true } } },
  });
  if (!shift) return jsonError("not found", 404);
  if (shift.guardId || shift.claimedAt) return jsonError("This shift already has someone on it. Make it an open shift first.", 409);
  if (shift.status === "CANCELLED") return jsonError("This shift is cancelled.", 409);
  if (shift.startAt <= new Date()) return jsonError("This shift has already started.", 409);

  const { eligible, ineligible } = await shiftCandidates(auth.companyId, shift, { guardIds });
  const existing = await prisma.shiftOffer.findMany({ where: { shiftId: shift.id, guardId: { in: eligible.map((c) => c.guardId) } } });
  const skip = new Set(existing.filter((o) => ["OFFERED", "CLAIMED", "APPROVED"].includes(o.status)).map((o) => o.guardId));
  const toOffer = eligible.filter((c) => !skip.has(c.guardId));

  if (toOffer.length) {
    await prisma.$transaction(
      toOffer.map((c) =>
        prisma.shiftOffer.upsert({
          where: { shiftId_guardId: { shiftId: shift.id, guardId: c.guardId } },
          create: { companyId: auth.companyId, shiftId: shift.id, guardId: c.guardId, status: "OFFERED" },
          update: { status: "OFFERED", needsApproval: false, respondedAt: null, decidedBy: null },
        }),
      ),
    );
    const { tz } = await getPaySettings(auth.companyId);
    const body = `Open shift: ${shift.site.name} ${shiftLabel(shift.startAt, shift.endAt, tz)}. Reply in the Vigilo app.`;
    await Promise.all(toOffer.map((c) => trySms(c.phone, body, c.guardId)));
    await logChanges(auth.companyId, actorName(auth), [{ shiftId: shift.id, rosterId: shift.rosterId, action: "OFFER", summary: `Offered to ${toOffer.length} eligible employee${toOffer.length === 1 ? "" : "s"}` }]);
  }

  return NextResponse.json({
    offered: toOffer.length,
    alreadyOffered: eligible.length - toOffer.length,
    ineligible: ineligible.map(({ name, reason }) => ({ name, reason })),
  });
}
