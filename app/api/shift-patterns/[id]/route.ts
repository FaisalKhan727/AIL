import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { jsonError, requireAdmin } from "@/lib/api";
import { patternSchema } from "@/lib/scheduling/pattern-schema";

const load = (id: string, companyId: string) => prisma.shiftTemplate.findFirst({ where: { id, site: { companyId } } });

export async function PATCH(req: Request, { params }: { params: { id: string } }) {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  const cur = await load(params.id, auth.companyId);
  if (!cur) return jsonError("not found", 404);
  const parsed = patternSchema.partial().safeParse(await req.json().catch(() => null));
  if (!parsed.success) return jsonError(parsed.error.issues[0]?.message || "validation", 400);
  const d = parsed.data;
  const start = d.startTime ?? cur.startTime, end = d.endTime ?? cur.endTime;
  const row = await prisma.shiftTemplate.update({
    where: { id: cur.id },
    data: { ...d, daysOfWeek: d.daysOfWeek ? d.daysOfWeek.join(",") : undefined, role: d.role === undefined ? undefined : d.role ?? null, crossesMidnight: end <= start },
  });
  return NextResponse.json(row);
}

// Shifts already made from a pattern keep their times; they just lose the link.
export async function DELETE(_req: Request, { params }: { params: { id: string } }) {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  const cur = await load(params.id, auth.companyId);
  if (!cur) return jsonError("not found", 404);
  await prisma.shift.updateMany({ where: { templateId: cur.id }, data: { templateId: null } });
  await prisma.shiftTemplate.delete({ where: { id: cur.id } });
  return NextResponse.json({ ok: true });
}
