import { prisma } from "@/lib/prisma";
import { jsonError, requireGuard } from "@/lib/api";
import { audit } from "@/lib/server/audit";
import { fileResponse } from "@/lib/server/hr";

export const dynamic = "force-dynamic";

/** A shared document's file, for the employee it belongs to only. */
export async function GET(_req: Request, { params }: { params: { id: string } }) {
  const auth = await requireGuard();
  if ("error" in auth) return auth.error;
  const doc = await prisma.employeeDocument.findFirst({
    where: { id: params.id, guardId: auth.guardId, companyId: auth.companyId, visibleToEmployee: true },
    include: { file: true },
  });
  if (!doc?.file) return jsonError("not found", 404);
  await audit({ companyId: auth.companyId, actorType: "GUARD", actorId: auth.guardId, action: "hr.document_viewed", targetType: "GUARD", targetId: auth.guardId, summary: `Employee opened "${doc.title}" in the staff app`, meta: { documentId: doc.id } });
  return fileResponse(doc.file.data, doc.mime, doc.fileName);
}
