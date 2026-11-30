import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { jsonError, requireAdmin } from "@/lib/api";
import { moduleOff } from "@/lib/server/modules";
import { auditAdmin } from "@/lib/server/audit";
import { newCheckpointToken } from "@/lib/patrol/tokens";
import { checkpointData, checkpointSchema, checkpointSelect } from "@/lib/server/patrol-setup";

const patchSchema = checkpointSchema.partial().extend({
  // A new QR token: the old label stops working (e.g. a photo of it is going around).
  regenerateQr: z.boolean().optional(),
});

export async function PATCH(req: Request, { params }: { params: { id: string } }) {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  const off = await moduleOff(auth.companyId, "security");
  if (off) return off;
  const cp = await prisma.checkpoint.findFirst({ where: { id: params.id, companyId: auth.companyId } });
  if (!cp) return jsonError("not found", 404);
  const parsed = patchSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return jsonError(parsed.error.issues[0]?.message || "validation", 400);
  const { regenerateQr, ...rest } = parsed.data;
  // Moving to another site drops the old site's sub-site.
  if (rest.siteId && rest.siteId !== cp.siteId && rest.zoneId === undefined) rest.zoneId = null;
  const checked = await checkpointData(auth.companyId, { ...rest, siteId: rest.siteId ?? cp.siteId ?? undefined }, cp.id);
  if ("error" in checked) return jsonError(checked.error, checked.status);
  const fresh = await prisma.checkpoint.update({ where: { id: cp.id }, data: { ...checked.data, ...(regenerateQr ? { qrCode: newCheckpointToken() } : {}) }, select: checkpointSelect });
  await auditAdmin(auth, regenerateQr ? "patrol.checkpoint_qr_regenerated" : "patrol.checkpoint_updated", {
    targetType: "Checkpoint", targetId: cp.id, summary: regenerateQr ? `New QR code for ${fresh.name}; the old label no longer works` : `Updated checkpoint ${fresh.name}`,
    meta: { fields: Object.keys(rest), nfcChanged: rest.nfcUid !== undefined && fresh.nfcUid !== cp.nfcUid },
  });
  return NextResponse.json(fresh);
}

export async function DELETE(_req: Request, { params }: { params: { id: string } }) {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  const off = await moduleOff(auth.companyId, "security");
  if (off) return off;
  const cp = await prisma.checkpoint.findFirst({ where: { id: params.id, companyId: auth.companyId } });
  if (!cp) return jsonError("not found", 404);
  const scans = await prisma.patrolScan.count({ where: { stopId: cp.id, job: { companyId: auth.companyId } } });
  if (scans > 0) return jsonError("This checkpoint has scan history. Switch it off instead of deleting it.", 409);
  await prisma.checkpoint.delete({ where: { id: cp.id } }); // its route items go with it
  await auditAdmin(auth, "patrol.checkpoint_deleted", { targetType: "Checkpoint", targetId: cp.id, summary: `Deleted checkpoint ${cp.name}` });
  return NextResponse.json({ ok: true });
}
