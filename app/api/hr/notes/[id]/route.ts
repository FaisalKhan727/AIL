import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { jsonError } from "@/lib/api";
import { auditAdmin } from "@/lib/server/audit";
import { dateOnly, noteSchema, requireHrRecord, serialiseNote } from "@/lib/server/hr";

export const dynamic = "force-dynamic";

const find = (id: string) => (companyId: string) =>
  prisma.hrNote.findFirst({ where: { id, companyId }, include: { guard: { select: { firstName: true, lastName: true } } } });

export async function PATCH(req: Request, { params }: { params: { id: string } }) {
  const r = await requireHrRecord(find(params.id));
  if ("error" in r) return r.error;
  const note = r.record;
  const parsed = noteSchema.partial().safeParse(await req.json().catch(() => null));
  if (!parsed.success) return jsonError(parsed.error.issues[0]?.message || "validation", 400);
  const d = parsed.data;
  if (d.documentId && !(await prisma.employeeDocument.findFirst({ where: { id: d.documentId, guardId: note.guardId, companyId: r.auth.companyId }, select: { id: true } }))) {
    return jsonError("Attach a document from this employee's file", 400);
  }
  const kind = d.kind ?? note.kind;
  const updated = await prisma.hrNote.update({
    where: { id: note.id },
    data: {
      kind, level: kind === "WARNING" ? (d.level ?? note.level ?? "VERBAL") : null,
      date: d.date ? dateOnly(d.date)! : undefined, title: d.title, body: d.body, documentId: d.documentId,
    },
    include: { document: { select: { id: true, title: true, mime: true } } },
  });
  await auditAdmin(r.auth, "hr.note_updated", {
    targetType: "GUARD", targetId: note.guardId,
    summary: `Edited a ${kind.toLowerCase()} for ${note.guard.firstName} ${note.guard.lastName}`,
    meta: { noteId: note.id, fields: Object.keys(d) },
  });
  return NextResponse.json(serialiseNote(updated));
}

export async function DELETE(_req: Request, { params }: { params: { id: string } }) {
  const r = await requireHrRecord(find(params.id));
  if ("error" in r) return r.error;
  const note = r.record;
  await prisma.hrNote.delete({ where: { id: note.id } });
  await auditAdmin(r.auth, "hr.note_deleted", {
    targetType: "GUARD", targetId: note.guardId,
    summary: `Deleted a ${note.kind.toLowerCase()} ("${note.title}") for ${note.guard.firstName} ${note.guard.lastName}`,
    meta: { noteId: note.id, kind: note.kind, level: note.level, date: note.date },
  });
  return NextResponse.json({ ok: true });
}
