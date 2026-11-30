import { NextResponse } from "next/server";
import { z } from "zod";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { jsonError, requireAdmin } from "@/lib/api";
import { requireFeature } from "@/lib/server/subscription";
import { itemsSchema, parseItems } from "@/lib/inspections";
import { ensureStarterTemplates } from "@/lib/server/inspections";

export async function GET() {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  await ensureStarterTemplates(auth.companyId);
  const rows = await prisma.inspectionTemplate.findMany({
    where: { companyId: auth.companyId },
    orderBy: [{ active: "desc" }, { name: "asc" }],
    include: { _count: { select: { inspections: true } } },
  });
  return NextResponse.json(rows.map((t) => ({
    id: t.id, name: t.name, active: t.active, builtin: Boolean(t.builtinKey), items: parseItems(t.items), used: t._count.inspections, updatedAt: t.updatedAt,
  })));
}

const schema = z.union([
  z.object({ copyFrom: z.string().min(1), name: z.string().trim().min(2).max(120).optional() }),
  z.object({ name: z.string().trim().min(2, "Name the checklist").max(120), items: itemsSchema, active: z.boolean().optional() }),
]);

// Create a checklist, or copy an existing one ({ copyFrom }).
export async function POST(req: Request) {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  const gated = await requireFeature(auth.companyId, "inspections");
  if (gated) return gated;
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return jsonError(parsed.error.issues[0]?.message || "validation", 400);
  const d = parsed.data;
  if ("copyFrom" in d) {
    const src = await prisma.inspectionTemplate.findFirst({ where: { id: d.copyFrom, companyId: auth.companyId } });
    if (!src) return jsonError("not found", 404);
    const t = await prisma.inspectionTemplate.create({
      data: { companyId: auth.companyId, name: d.name || `${src.name} (copy)`, items: src.items as Prisma.InputJsonValue },
    });
    return NextResponse.json({ id: t.id }, { status: 201 });
  }
  const t = await prisma.inspectionTemplate.create({
    data: { companyId: auth.companyId, name: d.name, items: d.items as unknown as Prisma.InputJsonValue, active: d.active ?? true },
  });
  return NextResponse.json({ id: t.id }, { status: 201 });
}
