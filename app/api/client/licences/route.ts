import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { NOT_DELIVERABLE } from "@/lib/client-portal";
import { clientLicence, guardLabeller, type ClientLicence } from "@/lib/client-timesheets";
import { guarded, portalScope, publishedShift, requireClientSection } from "@/lib/server/client-portal";

const DAY = 86_400_000;

// Licences of the guards who worked at the client's locations in the last
// 30 days or are rostered there in the next 14 (published shifts only): type,
// issuing state, expiry, status and how it was verified. Never the document
// or photo, the verifier's name or notes; the licence number only when the
// company turns that on (client_portal_show_licence_numbers).
export async function GET() {
  const auth = await requireClientSection("licences");
  if ("error" in auth) return auth.error;
  return guarded(async () => {
    const scope = await portalScope(auth);
    const now = new Date();
    const shifts = await prisma.shift.findMany({
      where: {
        companyId: auth.companyId,
        siteId: { in: scope.siteIds },
        guardId: { not: null },
        status: { notIn: NOT_DELIVERABLE },
        startAt: { gte: new Date(now.getTime() - 30 * DAY), lt: new Date(now.getTime() + 14 * DAY) },
        OR: [{ startAt: { lte: now } }, publishedShift],
      },
      select: { guardId: true, startAt: true, guard: { select: { firstName: true, lastName: true } } },
      orderBy: { startAt: "asc" },
    });
    const guards = new Map<string, { firstName: string; lastName: string }>();
    for (const s of shifts) if (s.guardId && s.guard && !guards.has(s.guardId)) guards.set(s.guardId, s.guard);
    const ids = Array.from(guards.keys());
    // Hidden names are numbered alphabetically, so the order says nothing about who's who.
    if (!scope.showNames) ids.sort((a, b) => `${guards.get(a)!.firstName} ${guards.get(a)!.lastName}`.localeCompare(`${guards.get(b)!.firstName} ${guards.get(b)!.lastName}`));
    const label = guardLabeller(scope.showNames);
    const labels = new Map(ids.map((id) => [id, label(id, guards.get(id))!]));
    const rows = ids.length
      ? await prisma.licence.findMany({
          where: { companyId: auth.companyId, guardId: { in: ids } },
          select: { id: true, guardId: true, type: true, number: true, state: true, expiryDate: true, verification: true, verifyMethod: true, verifiedAt: true },
        })
      : [];
    const licences = rows
      .map((l) => clientLicence(l, labels.get(l.guardId)!, { showNumbers: scope.showLicenceNumbers, now }))
      .filter((l): l is ClientLicence => l !== null);
    const byGuard = ids.map((id) => {
      const mine = licences.filter((l) => l.guard === labels.get(id)).sort((a, b) => Number(b.security) - Number(a.security) || a.type.localeCompare(b.type));
      return { guard: labels.get(id)!, licences: mine };
    });
    return NextResponse.json({
      showNumbers: scope.showLicenceNumbers,
      showNames: scope.showNames,
      guards: byGuard,
      totals: {
        guards: ids.length,
        valid: licences.filter((l) => l.security && l.status === "VALID").length,
        expiring: licences.filter((l) => l.security && l.status === "EXPIRING").length,
        expired: licences.filter((l) => l.security && l.status === "EXPIRED").length,
        unverified: licences.filter((l) => l.security && !l.verified).length,
        withoutLicence: byGuard.filter((g) => !g.licences.some((l) => l.security)).length,
      },
    });
  });
}
