import { NextResponse } from "next/server";
import { z } from "zod";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { jsonError, requireAdmin } from "@/lib/api";
import { itemsSchema } from "@/lib/inspections";

const schema = z.object({
  name: z.string().trim().min(2, "Name the checklist").max(120).optional(),
  items: itemsSchema.optional(),
  active: z.boolean().optional(),
});

// Edit a checklist. Past inspections keep the items they were answered
// against (stored on the inspection), so editing never rewrites results.
export async function PATCH(req: Request, { params }: { params: { id: string } }) {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  const t = await prisma.inspectionTemplate.findFirst({ where: { id: params.id, companyId: auth.companyId } });
  if (!t) return jsonError("not found", 404);
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return jsonError(parsed.error.issues[0]?.message || "validation", 400);
  const d = parsed.data;
  const row = await prisma.inspectionTemplate.update({
    where: { id: t.id },
    data: { name: d.name, active: d.active, ...(d.items ? { items: d.items as unknown as Prisma.InputJsonValue } : {}) },
  });
  return NextResponse.json({ id: row.id });
}
