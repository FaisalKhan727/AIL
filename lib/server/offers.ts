import { prisma } from "@/lib/prisma";
import { logChanges } from "@/lib/server/shift-history";
import { enqueueMany } from "@/lib/jobs";
import { getPaySettings } from "@/lib/server/payroll";
import { shiftCandidates } from "@/lib/server/self-service";
import { shiftLabel } from "@/lib/scheduling/self-service";

export type OfferResult =
  | { ok: true; offered: number; offeredNames: string[]; alreadyOffered: number; ineligible: { name: string; reason: string }[] }
  | { ok: false; status: number; message: string };

/**
 * Offer an open shift to everyone eligible (or to the given employees, if
 * they're eligible): records an OFFERED ShiftOffer for each and texts them.
 * Anyone already offered, or with a claim in, isn't texted again. The first
 * to accept gets it through the normal claim (with approval if that's on).
 */
export async function offerShift(companyId: string, actor: string, shiftId: string, guardIds?: string[]): Promise<OfferResult> {
  const shift = await prisma.shift.findFirst({
    where: { id: shiftId, roster: { companyId } },
    select: { id: true, rosterId: true, siteId: true, startAt: true, endAt: true, breakMins: true, guardId: true, claimedAt: true, status: true, site: { select: { name: true } } },
  });
  if (!shift) return { ok: false, status: 404, message: "not found" };
  if (shift.guardId || shift.claimedAt) return { ok: false, status: 409, message: "This shift already has someone on it. Make it an open shift first." };
  if (shift.status === "CANCELLED") return { ok: false, status: 409, message: "This shift is cancelled." };
  if (shift.startAt <= new Date()) return { ok: false, status: 409, message: "This shift has already started." };

  const { eligible, ineligible } = await shiftCandidates(companyId, shift, { guardIds });
  // Keep the caller's order (e.g. best suggestion first) when names are given.
  const ordered = guardIds ? guardIds.map((id) => eligible.find((c) => c.guardId === id)).filter((c): c is (typeof eligible)[number] => Boolean(c)) : eligible;
  const existing = await prisma.shiftOffer.findMany({ where: { shiftId: shift.id, guardId: { in: ordered.map((c) => c.guardId) } } });
  const skip = new Set(existing.filter((o) => ["OFFERED", "CLAIMED", "APPROVED"].includes(o.status)).map((o) => o.guardId));
  const toOffer = ordered.filter((c) => !skip.has(c.guardId));

  if (toOffer.length) {
    await prisma.$transaction(
      toOffer.map((c) =>
        prisma.shiftOffer.upsert({
          where: { shiftId_guardId: { shiftId: shift.id, guardId: c.guardId } },
          create: { companyId, shiftId: shift.id, guardId: c.guardId, status: "OFFERED" },
          update: { status: "OFFERED", needsApproval: false, respondedAt: null, decidedBy: null },
        }),
      ),
    );
    const { tz } = await getPaySettings(companyId);
    const body = `Open shift: ${shift.site.name} ${shiftLabel(shift.startAt, shift.endAt, tz)}. Reply in the Vigilo app.`;
    // Queued: offering to everyone eligible can mean hundreds of texts.
    await enqueueMany(toOffer.map((c) => ({ kind: "sms.send", companyId, payload: { to: c.phone, body, guardId: c.guardId }, dedupeKey: `offer:${shift.id}:${c.guardId}` })));
    await logChanges(companyId, actor, [{ shiftId: shift.id, rosterId: shift.rosterId, action: "OFFER", summary: `Offered to ${toOffer.length === 1 ? toOffer[0].name : `${toOffer.length} eligible employees`}` }]);
  }
  return {
    ok: true,
    offered: toOffer.length,
    offeredNames: toOffer.map((c) => c.name),
    alreadyOffered: ordered.length - toOffer.length,
    ineligible: ineligible.map(({ name, reason }) => ({ name, reason })),
  };
}
