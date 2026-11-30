import { NextResponse } from "next/server";
import { z } from "zod";
import { jsonError, requireAdmin } from "@/lib/api";
import { actorName } from "@/lib/server/crud";
import { offerShift } from "@/lib/server/offers";

const schema = z.object({ guardIds: z.array(z.string().min(1).max(64)).max(500).optional() }).nullish();

/** Offer an open shift to everyone eligible, or to the given employees. */
export async function POST(req: Request, { params }: { params: { id: string } }) {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  const raw = await req.text();
  const parsed = schema.safeParse(raw ? (() => { try { return JSON.parse(raw); } catch { return undefined; } })() : null);
  if (!parsed.success) return jsonError("Send an optional list of guardIds.", 400);
  const r = await offerShift(auth.companyId, actorName(auth), params.id, parsed.data?.guardIds);
  if (!r.ok) return jsonError(r.message, r.status);
  return NextResponse.json({ offered: r.offered, alreadyOffered: r.alreadyOffered, ineligible: r.ineligible });
}
