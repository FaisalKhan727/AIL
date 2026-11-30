import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { jsonError } from "@/lib/api";
import { auditAdmin } from "@/lib/server/audit";
import { actorName, dateOnly, requireHrRecord, ymd } from "@/lib/server/hr";

export const dynamic = "force-dynamic";

const find = (id: string) => (companyId: string) =>
  prisma.hrChecklistItem.findFirst({ where: { id, companyId }, include: { guard: { select: { firstName: true, lastName: true } } } });

const patchSchema = z.object({
  done: z.boolean().optional(),
  dueAt: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  note: z.string().trim().max(500).nullable().optional(),
}).strict();

export async function PATCH(req: Request, { params }: { params: { id: string } }) {
  const r = await requireHrRecord(find(params.id));
  if ("error" in r) return r.error;
  const item = r.record;
  const parsed = patchSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return jsonError(parsed.error.issues[0]?.message || "validation", 400);
  const d = parsed.data;
  const updated = await prisma.hrChecklistItem.update({
    where: { id: item.id },
    data: {
      ...(d.done === true && !item.completedAt ? { completedAt: new Date(), completedBy: actorName(r.auth) } : {}),
      ...(d.done === false ? { completedAt: null, completedBy: null } : {}),
      ...(d.dueAt !== undefined ? { dueAt: dateOnly(d.dueAt) } : {}),
      ...(d.note !== undefined ? { note: d.note || null } : {}),
    },
  });
  const what = d.done === true ? "Completed" : d.done === false ? "Reopened" : "Updated";
  await auditAdmin(r.auth, "hr.checklist_item_updated", {
    targetType: "GUARD", targetId: item.guardId,
    summary: `${what} "${item.label}" (${item.kind.toLowerCase()}) for ${item.guard.firstName} ${item.guard.lastName}`,
    meta: { itemId: item.id, key: item.key, kind: item.kind, fields: Object.keys(d) },
  });
  return NextResponse.json({ ...updated, dueAt: ymd(updated.dueAt) });
}

export async function DELETE(_req: Request, { params }: { params: { id: string } }) {
  const r = await requireHrRecord(find(params.id));
  if ("error" in r) return r.error;
  const item = r.record;
  await prisma.hrChecklistItem.delete({ where: { id: item.id } });
  await auditAdmin(r.auth, "hr.checklist_item_removed", {
    targetType: "GUARD", targetId: item.guardId,
    summary: `Removed "${item.label}" from ${item.guard.firstName} ${item.guard.lastName}'s ${item.kind.toLowerCase()}`,
    meta: { itemId: item.id, key: item.key, kind: item.kind },
  });
  return NextResponse.json({ ok: true });
}
