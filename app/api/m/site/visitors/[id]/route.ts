import { NextResponse } from "next/server";
import { z } from "zod";
import { jsonError } from "@/lib/api";
import { auditGuard, fieldGuard, guardSites } from "@/lib/server/field-ops/common";
import { signOutVisitor } from "@/lib/server/field-ops/registers";

const schema = z.object({ at: z.string().datetime({ offset: true }).nullish() });

/** Sign a visitor out (at a location the guard is rostered at). */
export async function POST(req: Request, { params }: { params: { id: string } }) {
  const g = await fieldGuard("security");
  if ("error" in g) return g.error;
  const parsed = schema.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) return jsonError("That sign-out couldn't be read.", 400);
  const sites = (await guardSites(g.companyId, g.guardId, g.isSupervisor)).map((s) => s.id);
  const r = await signOutVisitor(g.companyId, params.id, g.name, parsed.data.at ? new Date(parsed.data.at) : null, sites);
  if (!r.ok) return jsonError(r.message, r.status);
  if (!r.already) await auditGuard(g, "visitor.signed_out", `${g.name} signed a visitor out`, { type: "visitor", id: params.id });
  return NextResponse.json(r);
}
