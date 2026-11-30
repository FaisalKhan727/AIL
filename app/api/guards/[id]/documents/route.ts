import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { jsonError } from "@/lib/api";
import { auditAdmin } from "@/lib/server/audit";
import { DOC_CATEGORY_KEYS, checkUpload } from "@/lib/hr";
import { actorName, dateOnly, documentSelect, readUpload, requireEmployee, serialiseDocument, syncDetectedItems } from "@/lib/server/hr";

export const dynamic = "force-dynamic";

export async function GET(_req: Request, { params }: { params: { id: string } }) {
  const r = await requireEmployee(params.id, { hr: true });
  if ("error" in r) return r.error;
  const docs = await prisma.employeeDocument.findMany({ where: { guardId: r.guard.id, companyId: r.auth.companyId }, select: documentSelect, orderBy: { createdAt: "desc" } });
  return NextResponse.json({ documents: docs.map(serialiseDocument) });
}

const flag = (v: FormDataEntryValue | null) => v === "true" || v === "1" || v === "on";

// multipart/form-data: file, title, category, expiryDate?, visibleToEmployee?, requiresAcknowledgement?
export async function POST(req: Request, { params }: { params: { id: string } }) {
  const r = await requireEmployee(params.id, { hr: true });
  if ("error" in r) return r.error;
  const { auth, guard } = r;
  const up = await readUpload(req);
  if ("error" in up) return jsonError(up.error, up.status);
  if (!up.file) return jsonError("Choose a file to upload", 400);
  const check = checkUpload(up.file.bytes);
  if (!check.ok) return jsonError(check.error, check.error.includes("10 MB") ? 413 : 400);

  const title = String(up.form.get("title") ?? "").trim().slice(0, 160) || up.file.name.replace(/\.[a-z0-9]+$/i, "").slice(0, 160);
  const category = String(up.form.get("category") ?? "OTHER");
  if (!(DOC_CATEGORY_KEYS as string[]).includes(category)) return jsonError("Choose a document category", 400);
  const expiry = String(up.form.get("expiryDate") ?? "");
  if (expiry && !/^\d{4}-\d{2}-\d{2}$/.test(expiry)) return jsonError("Expiry date must be yyyy-MM-dd", 400);
  const visibleToEmployee = flag(up.form.get("visibleToEmployee"));
  const requiresAcknowledgement = flag(up.form.get("requiresAcknowledgement"));
  if (requiresAcknowledgement && !visibleToEmployee) return jsonError("Share the document with the employee to ask them to acknowledge it", 400);

  const doc = await prisma.employeeDocument.create({
    data: {
      companyId: auth.companyId, guardId: guard.id, category, title: title || "Document",
      fileName: up.file.name.slice(0, 160), mime: check.mime, size: up.file.bytes.length,
      expiryDate: dateOnly(expiry || null), visibleToEmployee, requiresAcknowledgement,
      uploadedBy: actorName(auth), uploadedById: auth.userId,
      file: { create: { data: Buffer.from(up.file.bytes) } },
    },
    select: documentSelect,
  });
  await auditAdmin(auth, "hr.document_uploaded", {
    targetType: "GUARD", targetId: guard.id,
    summary: `Uploaded "${doc.title}" to ${guard.firstName} ${guard.lastName}'s file`,
    meta: { documentId: doc.id, category, size: doc.size, visibleToEmployee, requiresAcknowledgement },
  });
  await syncDetectedItems(guard.id);
  return NextResponse.json(serialiseDocument(doc), { status: 201 });
}
