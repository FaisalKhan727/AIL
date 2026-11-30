import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { jsonError } from "@/lib/api";
import { auditAdmin, fieldAdmin } from "@/lib/server/field-ops/common";
import { assetSchema, issueAsset, issueSchema, returnAsset } from "@/lib/server/field-ops/registers";

const schema = z.discriminatedUnion("action", [
  assetSchema.omit({ siteId: true }).partial().extend({ action: z.literal("edit") }),
  issueSchema.extend({ action: z.literal("issue") }),
  z.object({ action: z.literal("return") }),
]);

/** Edit an item, issue it, or take it back. */
export async function PATCH(req: Request, { params }: { params: { id: string } }) {
  const auth = await fieldAdmin("security");
  if ("error" in auth) return auth.error;
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return jsonError(parsed.error.issues[0]?.message || "That change couldn't be read.", 400);
  const d = parsed.data;
  if (d.action === "edit") {
    const { action: _a, ...data } = d;
    void _a;
    const r = await prisma.siteAsset.updateMany({ where: { id: params.id, companyId: auth.companyId }, data });
    if (!r.count) return jsonError("Item not found", 404);
    await auditAdmin(auth, "asset.updated", `${auth.name} updated a key register item`, { type: "asset", id: params.id }, data);
    return NextResponse.json({ ok: true });
  }
  const r = d.action === "issue" ? await issueAsset(auth.companyId, params.id, auth.name, d) : await returnAsset(auth.companyId, params.id, auth.name);
  if (!r.ok) return jsonError(r.message, r.status);
  await auditAdmin(auth, d.action === "issue" ? "asset.issued" : "asset.returned", d.action === "issue" ? `${auth.name} issued an item to ${d.issuedTo}` : `${auth.name} took an item back`, { type: "asset", id: params.id });
  return NextResponse.json(r);
}
