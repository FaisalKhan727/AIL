import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { jsonError } from "@/lib/api";
import { auditAdmin, companySite, fieldAdmin } from "@/lib/server/field-ops/common";
import { POST_ORDER_MAX_BODY } from "@/lib/field-ops/post-orders";

/** Every post order with its location, current version and how many acknowledgements it has. */
export async function GET(req: Request) {
  const auth = await fieldAdmin();
  if ("error" in auth) return auth.error;
  const siteId = new URL(req.url).searchParams.get("siteId");
  const orders = await prisma.postOrder.findMany({
    where: { companyId: auth.companyId, ...(siteId ? { siteId } : {}) },
    include: { versions: { orderBy: { version: "desc" }, take: 1, select: { publishedAt: true, publishedBy: true, requireAck: true } } },
    orderBy: [{ active: "desc" }, { updatedAt: "desc" }],
    take: 1000,
  });
  const [sites, acks] = await Promise.all([
    prisma.site.findMany({ where: { companyId: auth.companyId }, select: { id: true, name: true, active: true }, orderBy: { name: "asc" } }),
    orders.length ? prisma.postOrderAck.groupBy({ by: ["postOrderId", "version"], where: { companyId: auth.companyId, postOrderId: { in: orders.map((o) => o.id) } }, _count: { _all: true } }) : Promise.resolve([]),
  ]);
  const names = new Map(sites.map((s) => [s.id, s.name]));
  return NextResponse.json({
    sites: sites.filter((s) => s.active).map((s) => ({ id: s.id, name: s.name })),
    orders: orders.map((o) => ({
      id: o.id, siteId: o.siteId, siteName: names.get(o.siteId) ?? "", title: o.title, active: o.active, version: o.currentVersion,
      publishedAt: o.versions[0]?.publishedAt.toISOString() ?? null, publishedBy: o.versions[0]?.publishedBy ?? null,
      acksForCurrent: acks.filter((a) => a.postOrderId === o.id && a.version === o.currentVersion).reduce((n, a) => n + a._count._all, 0),
    })),
  });
}

const schema = z.object({
  siteId: z.string().min(1).max(64),
  title: z.string().trim().min(2, "Give the post order a title").max(120),
  body: z.string().trim().min(10, "Write the instructions").max(POST_ORDER_MAX_BODY),
});

/** A new post order, published as version 1 (always needs acknowledging). */
export async function POST(req: Request) {
  const auth = await fieldAdmin();
  if ("error" in auth) return auth.error;
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return jsonError(parsed.error.issues[0]?.message || "That post order couldn't be read.", 400);
  const site = await companySite(auth.companyId, parsed.data.siteId);
  if (!site) return jsonError("Location not found", 404);
  const o = await prisma.postOrder.create({
    data: {
      companyId: auth.companyId, siteId: site.id, title: parsed.data.title, currentVersion: 1,
      versions: { create: { companyId: auth.companyId, version: 1, body: parsed.data.body, requireAck: true, publishedBy: auth.name } },
    },
  });
  await auditAdmin(auth, "post_order.published", `${auth.name} published "${o.title}" for ${site.name} (version 1)`, { type: "post_order", id: o.id });
  return NextResponse.json({ id: o.id }, { status: 201 });
}
