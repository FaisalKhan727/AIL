import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { jsonError, requireAdmin } from "@/lib/api";
import { moduleOff } from "@/lib/server/modules";
import { auditAdmin } from "@/lib/server/audit";
import { listZone, zoneSchema } from "@/lib/server/patrol-setup";

async function load(id: string, companyId: string) {
  return prisma.siteZone.findFirst({ where: { id, companyId } });
}

/** The zone with its access notes, for editing. Reading them is audited. */
export async function GET(_req: Request, { params }: { params: { id: string } }) {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  const off = await moduleOff(auth.companyId, "security");
  if (off) return off;
  const zone = await load(params.id, auth.companyId);
  if (!zone) return jsonError("not found", 404);
  if (zone.accessNotes) await auditAdmin(auth, "patrol.access_notes_viewed", { targetType: "SiteZone", targetId: zone.id, summary: `Viewed access notes for ${zone.name}` });
  return NextResponse.json(zone);
}

export async function PATCH(req: Request, { params }: { params: { id: string } }) {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  const off = await moduleOff(auth.companyId, "security");
  if (off) return off;
  const zone = await load(params.id, auth.companyId);
  if (!zone) return jsonError("not found", 404);
  const parsed = zoneSchema.omit({ siteId: true }).partial().safeParse(await req.json().catch(() => null));
  if (!parsed.success) return jsonError(parsed.error.issues[0]?.message || "validation", 400);
  const fresh = await prisma.siteZone.update({ where: { id: zone.id }, data: parsed.data });
  await auditAdmin(auth, "patrol.zone_updated", {
    targetType: "SiteZone", targetId: zone.id, summary: `Updated sub-site ${fresh.name}`,
    meta: { fields: Object.keys(parsed.data), accessNotesChanged: parsed.data.accessNotes !== undefined && parsed.data.accessNotes !== zone.accessNotes },
  });
  return NextResponse.json(listZone(fresh));
}

export async function DELETE(_req: Request, { params }: { params: { id: string } }) {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  const off = await moduleOff(auth.companyId, "security");
  if (off) return off;
  const zone = await load(params.id, auth.companyId);
  if (!zone) return jsonError("not found", 404);
  // Checkpoints in it stay at the site, without a sub-site.
  await prisma.siteZone.delete({ where: { id: zone.id } });
  await auditAdmin(auth, "patrol.zone_deleted", { targetType: "SiteZone", targetId: zone.id, summary: `Deleted sub-site ${zone.name}` });
  return NextResponse.json({ ok: true });
}
