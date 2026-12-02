import { prisma } from "@/lib/prisma";
import { jsonError } from "@/lib/api";
import { requireClientSection } from "@/lib/server/client-portal";

// An incident photo, only when the incident is at one of this client's locations.
export async function GET(_req: Request, { params }: { params: { id: string } }) {
  const auth = await requireClientSection("incidents");
  if ("error" in auth) return auth.error;
  const inc = await prisma.incident.findFirst({
    where: { id: params.id, companyId: auth.companyId },
    select: { siteId: true, photo: true },
  });
  const site = inc ? await prisma.site.findFirst({ where: { id: inc.siteId, companyId: auth.companyId, clientId: auth.clientId }, select: { id: true } }) : null;
  if (!inc?.photo || !site) return jsonError("not found", 404);
  return new Response(new Uint8Array(inc.photo.data), {
    headers: { "content-type": inc.photo.mime, "cache-control": "private, no-store", "x-content-type-options": "nosniff", "content-security-policy": "default-src 'none'" },
  });
}
