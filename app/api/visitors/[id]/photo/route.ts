import { prisma } from "@/lib/prisma";
import { jsonError } from "@/lib/api";
import { fieldAdmin, imageResponse } from "@/lib/server/field-ops/common";

export async function GET(_req: Request, { params }: { params: { id: string } }) {
  const auth = await fieldAdmin("security");
  if ("error" in auth) return auth.error;
  const p = await prisma.visitorPhoto.findFirst({ where: { visitorId: params.id, visitor: { companyId: auth.companyId } } });
  if (!p) return jsonError("Photo not found", 404);
  return imageResponse(p.mime, p.data);
}
