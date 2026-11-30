import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { jsonError, requireAdmin } from "@/lib/api";
import { moduleOff } from "@/lib/server/modules";
import { checkpointSelect, listZone } from "@/lib/server/patrol-setup";

// One site's sub-sites and checkpoints. Gate codes are masked here; the zone
// editor loads them from /api/patrol-zones/[id].
export async function GET(_req: Request, { params }: { params: { id: string } }) {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  const off = await moduleOff(auth.companyId, "security");
  if (off) return off;
  const site = await prisma.site.findFirst({
    where: { id: params.id, companyId: auth.companyId },
    select: {
      id: true, name: true, address: true, latitude: true, longitude: true, geofenceM: true, client: { select: { id: true, name: true } },
      zones: { orderBy: [{ position: "asc" }, { name: "asc" }] },
      checkpoints: { select: checkpointSelect, orderBy: [{ position: "asc" }, { name: "asc" }] },
      patrolRuns: { select: { run: { select: { id: true, code: true, name: true } } } },
    },
  });
  if (!site) return jsonError("not found", 404);
  return NextResponse.json({ ...site, zones: site.zones.map(listZone), patrolRuns: site.patrolRuns.map((r) => r.run) });
}
