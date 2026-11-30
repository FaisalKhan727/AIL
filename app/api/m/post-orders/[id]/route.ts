import { NextResponse } from "next/server";
import { z } from "zod";
import { jsonError } from "@/lib/api";
import { auditGuard, fieldGuard, guardSites } from "@/lib/server/field-ops/common";
import { acknowledge } from "@/lib/server/field-ops/post-orders";
import { prisma } from "@/lib/prisma";

const schema = z.object({ version: z.number().int().positive() });

/** "I have read and understood these instructions" for one version. */
export async function POST(req: Request, { params }: { params: { id: string } }) {
  const g = await fieldGuard();
  if ("error" in g) return g.error;
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return jsonError("Say which version you read.", 400);
  // Only post orders at a location the guard works at (any time in the next or last 12 hours, or ever rostered there).
  const order = await prisma.postOrder.findFirst({ where: { id: params.id, companyId: g.companyId }, select: { siteId: true } });
  if (!order) return jsonError("Post order not found", 404);
  const near = (await guardSites(g.companyId, g.guardId, false)).some((s) => s.id === order.siteId);
  const ever = near || (await prisma.shift.count({ where: { companyId: g.companyId, guardId: g.guardId, siteId: order.siteId, publishedAt: { not: null } } })) > 0;
  if (!ever) return jsonError("Post order not found", 404);
  const r = await acknowledge(g.companyId, g.guardId, params.id, parsed.data.version);
  if (!r.ok) return jsonError(r.message, r.status);
  await auditGuard(g, "post_order.acknowledged", `${g.name} acknowledged "${r.title}" (version ${parsed.data.version})`, { type: "post_order", id: params.id });
  return NextResponse.json({ ok: true });
}
