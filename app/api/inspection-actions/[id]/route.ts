import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { jsonError, requireAdmin } from "@/lib/api";

const schema = z.object({
  status: z.enum(["OPEN", "DONE"]).optional(),
  text: z.string().trim().min(2).max(500).optional(),
  assignee: z.string().trim().max(120).nullish(),
  dueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullish().or(z.literal("").transform(() => null)),
});

// Mark a follow-up done (or reopen it), or change its text, assignee or due date.
export async function PATCH(req: Request, { params }: { params: { id: string } }) {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  const a = await prisma.inspectionAction.findFirst({ where: { id: params.id, companyId: auth.companyId } });
  if (!a) return jsonError("not found", 404);
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return jsonError(parsed.error.issues[0]?.message || "validation", 400);
  const d = parsed.data;
  const done = d.status === "DONE" && a.status !== "DONE";
  const reopened = d.status === "OPEN" && a.status !== "OPEN";
  const row = await prisma.inspectionAction.update({
    where: { id: a.id },
    data: {
      ...(d.text !== undefined ? { text: d.text } : {}),
      ...(d.assignee !== undefined ? { assignee: d.assignee || null } : {}),
      ...(d.dueDate !== undefined ? { dueDate: d.dueDate ? new Date(`${d.dueDate}T00:00:00.000Z`) : null } : {}),
      ...(done ? { status: "DONE", doneAt: new Date(), doneBy: auth.session.user.name || "Office" } : {}),
      ...(reopened ? { status: "OPEN", doneAt: null, doneBy: null } : {}),
    },
  });
  return NextResponse.json({ id: row.id, status: row.status, doneAt: row.doneAt, doneBy: row.doneBy });
}
