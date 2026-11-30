import { NextResponse } from "next/server";
import { z } from "zod";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { jsonError } from "@/lib/api";
import { auditAdmin } from "@/lib/server/audit";
import { DOC_CATEGORY_KEYS } from "@/lib/hr";
import { dateOnly, documentSelect, requireHrRecord, serialiseDocument } from "@/lib/server/hr";

export const dynamic = "force-dynamic";

const find = (id: string) => (companyId: string) =>
  prisma.employeeDocument.findFirst({ where: { id, companyId }, select: { ...documentSelect, guard: { select: { firstName: true, lastName: true } } } });

export async function GET(_req: Request, { params }: { params: { id: string } }) {
  const r = await requireHrRecord(find(params.id));
  if ("error" in r) return r.error;
  const { guard: _g, ...doc } = r.record;
  return NextResponse.json(serialiseDocument(doc));
}

const patchSchema = z.object({
  title: z.string().trim().min(1).max(160).optional(),
  category: z.enum(DOC_CATEGORY_KEYS).optional(),
  expiryDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  visibleToEmployee: z.boolean().optional(),
  requiresAcknowledgement: z.boolean().optional(),
}).strict();

export async function PATCH(req: Request, { params }: { params: { id: string } }) {
  const r = await requireHrRecord(find(params.id));
  if ("error" in r) return r.error;
  const doc = r.record;
  const parsed = patchSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return jsonError(parsed.error.issues[0]?.message || "validation", 400);
  const d = parsed.data;
  const visible = d.visibleToEmployee ?? doc.visibleToEmployee;
  const ack = d.requiresAcknowledgement ?? doc.requiresAcknowledgement;
  if (ack && !visible) return jsonError("Share the document with the employee to ask them to acknowledge it", 400);
  const data: Prisma.EmployeeDocumentUpdateInput = { title: d.title, category: d.category, visibleToEmployee: d.visibleToEmployee, requiresAcknowledgement: d.requiresAcknowledgement };
  if (d.expiryDate !== undefined) { data.expiryDate = dateOnly(d.expiryDate); data.lastAlertDays = null; }
  const updated = await prisma.employeeDocument.update({ where: { id: doc.id }, data, select: documentSelect });
  await auditAdmin(r.auth, "hr.document_updated", {
    targetType: "GUARD", targetId: doc.guardId,
    summary: `Updated "${updated.title}" on ${doc.guard.firstName} ${doc.guard.lastName}'s file`,
    meta: { documentId: doc.id, fields: Object.keys(d) },
  });
  return NextResponse.json(serialiseDocument(updated));
}

export async function DELETE(_req: Request, { params }: { params: { id: string } }) {
  const r = await requireHrRecord(find(params.id));
  if ("error" in r) return r.error;
  const doc = r.record;
  await prisma.employeeDocument.delete({ where: { id: doc.id } });
  await auditAdmin(r.auth, "hr.document_deleted", {
    targetType: "GUARD", targetId: doc.guardId,
    summary: `Deleted "${doc.title}" from ${doc.guard.firstName} ${doc.guard.lastName}'s file`,
    meta: { documentId: doc.id, category: doc.category, acknowledgedAt: doc.acknowledgedAt },
  });
  return NextResponse.json({ ok: true });
}
