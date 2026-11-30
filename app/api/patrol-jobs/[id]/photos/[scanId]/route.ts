import { prisma } from "@/lib/prisma";
import { jsonError, requireAdmin } from "@/lib/api";
import { moduleOff } from "@/lib/server/modules";

// A checkpoint photo, served with headers that stop it being treated as anything but an image.
export async function GET(_req: Request, { params }: { params: { id: string; scanId: string } }) {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  const off = await moduleOff(auth.companyId, "security");
  if (off) return off;
  const p = await prisma.patrolScanPhoto.findFirst({ where: { scanId: params.scanId, scan: { jobId: params.id, job: { companyId: auth.companyId } } } });
  if (!p) return jsonError("not found", 404);
  return new Response(new Uint8Array(p.data), {
    headers: { "content-type": p.mime, "cache-control": "private, max-age=300", "x-content-type-options": "nosniff", "content-security-policy": "default-src 'none'" },
  });
}
