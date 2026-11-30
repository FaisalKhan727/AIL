import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { jsonError, requireOwner } from "@/lib/api";
import { auditAdmin } from "@/lib/server/audit";

// Revoke: the key stops working at once. Revoked keys stay listed.
export async function DELETE(_req: Request, { params }: { params: { id: string } }) {
  const auth = await requireOwner();
  if ("error" in auth) return auth.error;
  const key = await prisma.apiKey.findFirst({ where: { id: params.id, companyId: auth.companyId } });
  if (!key) return jsonError("not found", 404);
  if (key.revokedAt) return NextResponse.json({ ok: true });
  await prisma.apiKey.update({ where: { id: key.id }, data: { revokedAt: new Date() } });
  await auditAdmin(auth, "api_key.revoked", { targetType: "API_KEY", targetId: key.id, summary: `Revoked API key ${key.name} (vg_live_${key.prefix})` });
  return NextResponse.json({ ok: true });
}
