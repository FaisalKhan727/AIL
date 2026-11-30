import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { jsonError, requireAdmin } from "@/lib/api";
import { moduleOff } from "@/lib/server/modules";
import { auditAdmin } from "@/lib/server/audit";
import { shortCode } from "@/lib/patrol/tokens";
import { ensureQrCodes } from "@/lib/server/patrol-setup";

// What the QR label sheet prints: each checkpoint's token (the page draws the
// /c/<token> QR code), names and short code. ?siteId= and/or ?ids=a,b.
export async function GET(req: Request) {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  const off = await moduleOff(auth.companyId, "security");
  if (off) return off;
  const sp = new URL(req.url).searchParams;
  const siteId = sp.get("siteId");
  const ids = sp.get("ids")?.split(",").filter(Boolean).slice(0, 500);
  if (!siteId && !ids?.length) return jsonError("Choose a site or checkpoints.", 400);
  const where = { companyId: auth.companyId, active: true, ...(siteId ? { siteId } : {}), ...(ids?.length ? { id: { in: ids } } : {}) };
  const found = await prisma.checkpoint.findMany({ where, select: { id: true } });
  await ensureQrCodes(found.map((c) => c.id));
  const rows = await prisma.checkpoint.findMany({
    where,
    select: { id: true, name: true, method: true, qrCode: true, site: { select: { name: true } }, zone: { select: { name: true, position: true } }, position: true },
    orderBy: [{ position: "asc" }, { name: "asc" }],
  });
  rows.sort((a, b) => (a.zone?.position ?? -1) - (b.zone?.position ?? -1) || a.position - b.position);
  await auditAdmin(auth, "patrol.labels_printed", { targetType: siteId ? "Site" : "Checkpoint", targetId: siteId ?? null, summary: `Opened QR labels for ${rows.length} checkpoint${rows.length === 1 ? "" : "s"}` });
  return NextResponse.json(rows.map((r) => ({
    id: r.id, name: r.name, method: r.method, token: r.qrCode!, shortCode: shortCode(r.qrCode!), siteName: r.site?.name ?? null, zoneName: r.zone?.name ?? null,
  })));
}
