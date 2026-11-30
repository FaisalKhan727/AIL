import { NextResponse } from "next/server";
import { z } from "zod";
import { jsonError } from "@/lib/api";
import { auditGuard, fieldGuard, guardSites } from "@/lib/server/field-ops/common";
import { issueAsset, issueSchema, returnAsset } from "@/lib/server/field-ops/registers";

const schema = z.discriminatedUnion("action", [
  issueSchema.extend({ action: z.literal("issue") }),
  z.object({ action: z.literal("return") }),
]);

/** Issue an item to someone, or take it back. */
export async function POST(req: Request, { params }: { params: { id: string } }) {
  const g = await fieldGuard("security");
  if ("error" in g) return g.error;
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return jsonError(parsed.error.issues[0]?.message || "That request couldn't be read.", 400);
  const sites = (await guardSites(g.companyId, g.guardId, g.isSupervisor)).map((s) => s.id);
  const d = parsed.data;
  const r = d.action === "issue" ? await issueAsset(g.companyId, params.id, g.name, d, sites) : await returnAsset(g.companyId, params.id, g.name, sites);
  if (!r.ok) return jsonError(r.message, r.status);
  await auditGuard(g, d.action === "issue" ? "asset.issued" : "asset.returned", d.action === "issue" ? `${g.name} issued an item to ${d.issuedTo}` : `${g.name} took an item back`, { type: "asset", id: params.id });
  return NextResponse.json(r);
}
