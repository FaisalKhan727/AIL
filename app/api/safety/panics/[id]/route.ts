import { NextResponse } from "next/server";
import { z } from "zod";
import { jsonError } from "@/lib/api";
import { fieldAdmin } from "@/lib/server/field-ops/common";
import { actOnPanic } from "@/lib/server/field-ops/safety";

const schema = z.object({ action: z.enum(["acknowledge", "resolve"]), note: z.string().trim().max(1000).nullish().transform((v) => v || null) });

/** Acknowledge (someone is dealing with it) or resolve a panic alert. */
export async function POST(req: Request, { params }: { params: { id: string } }) {
  const auth = await fieldAdmin("security");
  if ("error" in auth) return auth.error;
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return jsonError("Choose acknowledge or resolve.", 400);
  const r = await actOnPanic(auth.companyId, params.id, parsed.data.action, { userId: auth.userId, name: auth.name }, parsed.data.note);
  if (!r.ok) return jsonError(r.message, r.status);
  return NextResponse.json(r);
}
