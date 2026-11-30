import { prisma } from "@/lib/prisma";
import { jsonError, requireAdmin } from "@/lib/api";

export async function GET(_req: Request, { params }: { params: { id: string; photoId: string } }) {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  const p = await prisma.inspectionPhoto.findFirst({ where: { id: params.photoId, inspectionId: params.id, inspection: { companyId: auth.companyId } } });
  if (!p) return jsonError("not found", 404);
  return new Response(new Uint8Array(p.data), {
    headers: { "content-type": p.mime, "cache-control": "private, max-age=300", "x-content-type-options": "nosniff", "content-security-policy": "default-src 'none'" },
  });
}
