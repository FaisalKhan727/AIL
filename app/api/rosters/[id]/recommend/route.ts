import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { jsonError, requireAdmin } from "@/lib/api";
import { openShiftsForRoster, suggestForShifts } from "@/lib/server/recommend";
import { withLogging } from "@/lib/log";

const schema = z.object({ shiftIds: z.array(z.string().min(1)).max(1000).optional() }).nullish();

/**
 * Suggested people for the roster's open shifts. Nothing is saved: the
 * manager reviews the suggestions and applies the ones they want.
 */
async function post(req: Request, { params }: { params: { id: string } }) {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return jsonError("validation", 400);
  const roster = await prisma.roster.findFirst({ where: { id: params.id, companyId: auth.companyId }, select: { id: true } });
  if (!roster) return jsonError("not found", 404);
  const open = await openShiftsForRoster(auth.companyId, roster.id, parsed.data?.shiftIds);
  const started = Date.now();
  const r = await suggestForShifts(auth.companyId, open.map((s) => ({ id: s.id, siteId: s.siteId, start: s.startAt, end: s.endAt, breakMins: s.breakMins })));
  const info = new Map(open.map((s) => [s.id, { siteName: s.site.name, startAt: s.startAt, endAt: s.endAt }]));
  return NextResponse.json({
    open: open.length,
    suggestions: r.suggestions.map((s) => ({ ...s, shift: info.get(s.shiftId) })),
    unfilled: r.unfilled.map((u) => ({ ...u, shift: info.get(u.shiftId) })),
    ms: Date.now() - started,
  });
}

// Request id on the response and in the logs; unexpected errors logged and reported (lib/log.ts).
export const POST = withLogging("/api/rosters/[id]/recommend", post);
