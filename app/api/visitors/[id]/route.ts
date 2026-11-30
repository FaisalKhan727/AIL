import { NextResponse } from "next/server";
import { z } from "zod";
import { jsonError } from "@/lib/api";
import { auditAdmin, fieldAdmin } from "@/lib/server/field-ops/common";
import { signOutVisitor } from "@/lib/server/field-ops/registers";

const schema = z.object({ action: z.literal("sign-out"), at: z.string().datetime({ offset: true }).nullish() });

/** Sign a visitor out from the office (e.g. after a roll-call). */
export async function PATCH(req: Request, { params }: { params: { id: string } }) {
  const auth = await fieldAdmin("security");
  if ("error" in auth) return auth.error;
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return jsonError("That change couldn't be read.", 400);
  const r = await signOutVisitor(auth.companyId, params.id, auth.name, parsed.data.at ? new Date(parsed.data.at) : null);
  if (!r.ok) return jsonError(r.message, r.status);
  if (!r.already) await auditAdmin(auth, "visitor.signed_out", `${auth.name} signed a visitor out`, { type: "visitor", id: params.id });
  return NextResponse.json(r);
}
