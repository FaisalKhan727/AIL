import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireClient } from "@/lib/api";
import { guarded, portalScope } from "@/lib/server/client-portal";

// Incidents reported at the client's locations, newest first, with their
// timeline. Internal fields (who it's assigned to, the notify flag) are left out.
export async function GET() {
  const auth = await requireClient();
  if ("error" in auth) return auth.error;
  return guarded(async () => {
    const scope = await portalScope(auth);
    const rows = await prisma.incident.findMany({
      where: { companyId: auth.companyId, siteId: { in: scope.siteIds } },
      select: {
        id: true, ref: true, siteId: true, type: true, severity: true, status: true, zone: true, narrative: true, persons: true, lossValue: true, occurredAt: true,
        alarm: { select: { ref: true } },
        photo: { select: { mime: true } },
        updates: { orderBy: { at: "asc" }, select: { id: true, at: true, actor: true, text: true } },
      },
      orderBy: { occurredAt: "desc" },
      take: 300,
    });
    const site = new Map(scope.sites.map((s) => [s.id, s.name]));
    return NextResponse.json({
      incidents: rows.map((i) => ({
        id: i.id,
        ref: i.ref,
        site: site.get(i.siteId) ?? "",
        type: i.type,
        severity: i.severity,
        status: i.status,
        zone: i.zone,
        narrative: i.narrative,
        persons: i.persons,
        lossValue: i.lossValue === null ? null : Number(i.lossValue),
        occurredAt: i.occurredAt,
        alarmRef: i.alarm?.ref ?? null,
        hasPhoto: Boolean(i.photo),
        updates: i.updates,
        canComment: i.status !== "ARCHIVED",
      })),
    });
  });
}
