import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { jsonError, requireAdmin } from "@/lib/api";
import { actorName } from "@/lib/server/crud";
import { offerShift } from "@/lib/server/offers";
import { assignCover, coverSettings, rankCover, releaseForCover } from "@/lib/server/replacement";

const schema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("release"), reason: z.string().trim().min(2, "Say why, e.g. called in sick").max(200) }),
  z.object({ action: z.literal("assign"), guardId: z.string().min(1), override: z.string().trim().max(300).optional() }),
  z.object({ action: z.literal("offer"), count: z.number().int().min(1).max(20).optional() }),
]);

/**
 * release: the rostered person can't work it; open it for cover.
 * assign: put someone on it now (published and texted).
 * offer: text the best few ranked replacements an offer.
 */
export async function POST(req: Request, { params }: { params: { id: string } }) {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return jsonError(parsed.error.issues[0]?.message || "validation", 400);
  const d = parsed.data;
  const who = actorName(auth);
  if (d.action === "release") {
    const r = await releaseForCover(auth.companyId, who, params.id, d.reason);
    if (!r.ok) return jsonError(r.message, r.status);
    const cfg = await coverSettings(auth.companyId);
    if (cfg.mode === "offer") {
      const { ranked } = await rankCover(auth.companyId, r.shift, [r.shift.guardId], cfg.offerCount);
      const o = ranked.length ? await offerShift(auth.companyId, who, params.id, ranked.map((x) => x.guardId)) : null;
      return NextResponse.json({ ok: true, offeredTo: o?.ok ? o.offeredNames : [] });
    }
    return NextResponse.json({ ok: true, offeredTo: [] });
  }
  if (d.action === "assign") {
    const r = await assignCover(auth.companyId, who, params.id, d.guardId, d.override);
    if (!r.ok) return jsonError(r.message, r.status);
    return NextResponse.json({ ok: true, warnings: r.warnings });
  }
  // offer
  const s = await prisma.shift.findFirst({ where: { id: params.id, roster: { companyId: auth.companyId } }, select: { id: true, siteId: true, startAt: true, endAt: true, breakMins: true, guardId: true, replacedGuardId: true, status: true } });
  if (!s) return jsonError("not found", 404);
  if (s.guardId && s.status === "REJECTED") {
    const rel = await releaseForCover(auth.companyId, who, s.id, "Declined");
    if (!rel.ok) return jsonError(rel.message, rel.status);
  } else if (s.guardId) return jsonError("Someone is on this shift. Release it for cover first.", 409);
  const count = d.count ?? (await coverSettings(auth.companyId)).offerCount;
  const { ranked } = await rankCover(auth.companyId, s, [s.guardId ?? s.replacedGuardId], count);
  if (!ranked.length) return jsonError("No one eligible to offer it to.", 409);
  const o = await offerShift(auth.companyId, who, s.id, ranked.map((x) => x.guardId));
  if (!o.ok) return jsonError(o.message, o.status);
  return NextResponse.json({ ok: true, offeredTo: o.offeredNames, alreadyOffered: o.alreadyOffered });
}
