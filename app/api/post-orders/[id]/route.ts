import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { jsonError } from "@/lib/api";
import { auditAdmin, fieldAdmin } from "@/lib/server/field-ops/common";
import { ackStatus } from "@/lib/server/field-ops/post-orders";
import { POST_ORDER_MAX_BODY, renderMarkdown } from "@/lib/field-ops/post-orders";

/** One post order: every version (newest first) and who has acknowledged the current one. */
export async function GET(_req: Request, { params }: { params: { id: string } }) {
  const auth = await fieldAdmin();
  if ("error" in auth) return auth.error;
  const o = await prisma.postOrder.findFirst({ where: { id: params.id, companyId: auth.companyId }, include: { versions: { orderBy: { version: "desc" } } } });
  if (!o) return jsonError("Post order not found", 404);
  const site = await prisma.site.findFirst({ where: { id: o.siteId, companyId: auth.companyId }, select: { name: true } });
  return NextResponse.json({
    id: o.id, siteId: o.siteId, siteName: site?.name ?? "", title: o.title, active: o.active, version: o.currentVersion,
    versions: o.versions.map((v) => ({ version: v.version, body: v.body, html: renderMarkdown(v.body), changeNote: v.changeNote, requireAck: v.requireAck, publishedAt: v.publishedAt.toISOString(), publishedBy: v.publishedBy })),
    staff: await ackStatus(auth.companyId, o.id),
  });
}

const schema = z.object({
  title: z.string().trim().min(2).max(120).optional(),
  active: z.boolean().optional(),
  // A new version of the text.
  body: z.string().trim().min(10, "Write the instructions").max(POST_ORDER_MAX_BODY).optional(),
  changeNote: z.string().trim().max(300).nullish().transform((v) => v || null),
  /** false: a minor correction that doesn't need everyone to acknowledge again. */
  requireAck: z.boolean().default(true),
});

/** Publish a new version, rename, or retire a post order. Old versions are kept. */
export async function PATCH(req: Request, { params }: { params: { id: string } }) {
  const auth = await fieldAdmin();
  if ("error" in auth) return auth.error;
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return jsonError(parsed.error.issues[0]?.message || "That change couldn't be read.", 400);
  const d = parsed.data;
  const o = await prisma.postOrder.findFirst({ where: { id: params.id, companyId: auth.companyId } });
  if (!o) return jsonError("Post order not found", 404);
  let version = o.currentVersion;
  if (d.body !== undefined) {
    const cur = await prisma.postOrderVersion.findUnique({ where: { postOrderId_version: { postOrderId: o.id, version: o.currentVersion } } });
    if (cur?.body === d.body) return jsonError("The instructions haven't changed.", 400);
    version = o.currentVersion + 1;
    const r = await prisma.$transaction(async (tx) => {
      const u = await tx.postOrder.updateMany({ where: { id: o.id, currentVersion: o.currentVersion }, data: { currentVersion: version, ...(d.title ? { title: d.title } : {}), ...(d.active !== undefined ? { active: d.active } : {}) } });
      if (u.count !== 1) return false;
      await tx.postOrderVersion.create({ data: { postOrderId: o.id, companyId: auth.companyId, version, body: d.body!, changeNote: d.changeNote, requireAck: d.requireAck, publishedBy: auth.name } });
      return true;
    });
    if (!r) return jsonError("Someone else just published a new version. Refresh and try again.", 409);
  } else {
    await prisma.postOrder.update({ where: { id: o.id }, data: { ...(d.title ? { title: d.title } : {}), ...(d.active !== undefined ? { active: d.active } : {}) } });
  }
  await auditAdmin(auth, d.body !== undefined ? "post_order.published" : "post_order.updated",
    d.body !== undefined ? `${auth.name} published version ${version} of "${d.title ?? o.title}"${d.requireAck ? "" : " (no new acknowledgement needed)"}` : `${auth.name} ${d.active === false ? "retired" : "updated"} "${d.title ?? o.title}"`,
    { type: "post_order", id: o.id });
  return NextResponse.json({ ok: true, version });
}
