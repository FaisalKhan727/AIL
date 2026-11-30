import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { jsonError, requireAdmin } from "@/lib/api";
import { moduleOff } from "@/lib/server/modules";
import { auditAdmin } from "@/lib/server/audit";
import { listZone, zoneSchema } from "@/lib/server/patrol-setup";

export async function POST(req: Request) {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  const off = await moduleOff(auth.companyId, "security");
  if (off) return off;
  const parsed = zoneSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return jsonError(parsed.error.issues[0]?.message || "validation", 400);
  const d = parsed.data;
  const site = await prisma.site.findFirst({ where: { id: d.siteId, companyId: auth.companyId }, select: { id: true, name: true } });
  if (!site) return jsonError("site not found", 404);
  const position = d.position ?? (await prisma.siteZone.count({ where: { siteId: site.id } }));
  const zone = await prisma.siteZone.create({ data: { ...d, position, companyId: auth.companyId } });
  await auditAdmin(auth, "patrol.zone_created", { targetType: "SiteZone", targetId: zone.id, summary: `Added sub-site ${zone.name} at ${site.name}` });
  return NextResponse.json(listZone(zone), { status: 201 });
}
