import { prisma } from "@/lib/prisma";
import { jsonError } from "@/lib/api";
import { fieldAdmin, imageResponse } from "@/lib/server/field-ops/common";

export async function GET(_req: Request, { params }: { params: { id: string; fileId: string } }) {
  const auth = await fieldAdmin("customForms");
  if ("error" in auth) return auth.error;
  const f = await prisma.formFile.findFirst({ where: { id: params.fileId, submissionId: params.id, submission: { companyId: auth.companyId } } });
  if (!f) return jsonError("File not found", 404);
  return imageResponse(f.mime, f.data);
}
