import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { jsonError } from "@/lib/api";
import { auditAdmin } from "@/lib/server/audit";
import { actorName, dateOnly, noteSchema, requireEmployee, serialiseNote } from "@/lib/server/hr";

export const dynamic = "force-dynamic";

// Performance and conduct notes: HR access only, every change audited.
export async function GET(_req: Request, { params }: { params: { id: string } }) {
  const r = await requireEmployee(params.id, { hr: true });
  if ("error" in r) return r.error;
  const notes = await prisma.hrNote.findMany({
    where: { guardId: r.guard.id, companyId: r.auth.companyId },
    include: { document: { select: { id: true, title: true, mime: true } } },
    orderBy: [{ date: "desc" }, { createdAt: "desc" }],
  });
  return NextResponse.json({ notes: notes.map(serialiseNote) });
}

export async function POST(req: Request, { params }: { params: { id: string } }) {
  const r = await requireEmployee(params.id, { hr: true });
  if ("error" in r) return r.error;
  const { auth, guard } = r;
  const parsed = noteSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return jsonError(parsed.error.issues[0]?.message || "validation", 400, parsed.error.flatten());
  const d = parsed.data;
  if (d.documentId && !(await prisma.employeeDocument.findFirst({ where: { id: d.documentId, guardId: guard.id, companyId: auth.companyId }, select: { id: true } }))) {
    return jsonError("Attach a document from this employee's file", 400);
  }
  const note = await prisma.hrNote.create({
    data: {
      companyId: auth.companyId, guardId: guard.id, kind: d.kind, level: d.kind === "WARNING" ? d.level ?? "VERBAL" : null,
      date: dateOnly(d.date)!, title: d.title, body: d.body ?? null, documentId: d.documentId ?? null,
      createdBy: actorName(auth), createdById: auth.userId,
    },
    include: { document: { select: { id: true, title: true, mime: true } } },
  });
  await auditAdmin(auth, "hr.note_created", {
    targetType: "GUARD", targetId: guard.id,
    summary: `Added a ${d.kind === "WARNING" ? `${(note.level ?? "").toLowerCase()} warning` : d.kind.toLowerCase()} for ${guard.firstName} ${guard.lastName}`,
    meta: { noteId: note.id, kind: d.kind, level: note.level },
  });
  return NextResponse.json(serialiseNote(note), { status: 201 });
}
