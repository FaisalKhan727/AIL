import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { jsonError, requireAdmin } from "@/lib/api";
import { actionInputSchema } from "@/lib/server/inspections";

// Add a follow-up action to an inspection.
export async function POST(req: Request, { params }: { params: { id: string } }) {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  const insp = await prisma.inspection.findFirst({ where: { id: params.id, companyId: auth.companyId }, select: { id: true } });
  if (!insp) return jsonError("not found", 404);
  const parsed = actionInputSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return jsonError(parsed.error.issues[0]?.message || "validation", 400);
  const d = parsed.data;
  const a = await prisma.inspectionAction.create({
    data: {
      inspectionId: insp.id, companyId: auth.companyId, text: d.text, assignee: d.assignee || null,
      dueDate: d.dueDate ? new Date(`${d.dueDate}T00:00:00.000Z`) : null, itemId: d.itemId || null,
    },
  });
  return NextResponse.json({ id: a.id }, { status: 201 });
}
