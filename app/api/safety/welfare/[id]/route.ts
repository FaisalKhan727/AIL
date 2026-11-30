import { NextResponse } from "next/server";
import { z } from "zod";
import { jsonError } from "@/lib/api";
import { fieldAdmin } from "@/lib/server/field-ops/common";
import { resolveMissed } from "@/lib/server/field-ops/safety";

const schema = z.object({ note: z.string().trim().min(2, "Say how it was followed up").max(1000) });

/** Record that a missed welfare check was followed up (e.g. "called, all OK"). */
export async function POST(req: Request, { params }: { params: { id: string } }) {
  const auth = await fieldAdmin("security");
  if ("error" in auth) return auth.error;
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return jsonError(parsed.error.issues[0]?.message || "Add a note.", 400);
  const ok = await resolveMissed(auth.companyId, params.id, { userId: auth.userId, name: auth.name }, parsed.data.note);
  if (!ok) return jsonError("Missed check not found, or already followed up.", 404);
  return NextResponse.json({ ok: true });
}
