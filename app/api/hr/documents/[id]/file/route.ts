import { prisma } from "@/lib/prisma";
import { auditAdmin } from "@/lib/server/audit";
import { fileResponse, requireHrRecord } from "@/lib/server/hr";

export const dynamic = "force-dynamic";

// The file itself. Every open is recorded in the audit log.
export async function GET(req: Request, { params }: { params: { id: string } }) {
  const r = await requireHrRecord((companyId) =>
    prisma.employeeDocument.findFirst({ where: { id: params.id, companyId }, include: { file: true, guard: { select: { firstName: true, lastName: true } } } }),
  );
  if ("error" in r) return r.error;
  const doc = r.record;
  if (!doc.file) return new Response(JSON.stringify({ error: "not found" }), { status: 404, headers: { "content-type": "application/json" } });
  await auditAdmin(r.auth, "hr.document_viewed", {
    targetType: "GUARD", targetId: doc.guardId,
    summary: `Opened "${doc.title}" on ${doc.guard.firstName} ${doc.guard.lastName}'s file`,
    meta: { documentId: doc.id, category: doc.category },
  });
  return fileResponse(doc.file.data, doc.mime, doc.fileName, new URL(req.url).searchParams.get("download") === "1");
}
