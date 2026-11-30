import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireAdmin } from "@/lib/api";
import { coverSettings } from "@/lib/server/replacement";
import { rankEach } from "@/lib/server/recommend";
import { withLogging } from "@/lib/log";

const DAY = 86_400_000;

/**
 * Shifts that need cover in the next 30 days: ones declined by the rostered
 * person, and ones released for cover that nobody has taken yet, each with
 * the best replacements ranked and any offers already out.
 */
async function get(_req: Request) {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  const companyId = auth.companyId;
  const now = new Date();
  const until = new Date(now.getTime() + 30 * DAY);
  const shifts = await prisma.shift.findMany({
    where: {
      companyId, startAt: { gt: now, lte: until }, status: { not: "CANCELLED" },
      OR: [{ status: "REJECTED", guardId: { not: null } }, { guardId: null, claimedAt: null, coverRequestedAt: { not: null } }],
    },
    select: {
      id: true, rosterId: true, siteId: true, startAt: true, endAt: true, breakMins: true, status: true, guardId: true, replacedGuardId: true,
      coverRequestedAt: true, coverReason: true, rejectedAt: true, rejectionReason: true,
      site: { select: { name: true } }, guard: { select: { firstName: true, lastName: true } },
      offers: { where: { status: { in: ["OFFERED", "CLAIMED"] } }, select: { guardId: true, status: true } },
    },
    orderBy: { startAt: "asc" },
    take: 50,
  });
  const replacedIds = Array.from(new Set(shifts.map((s) => s.replacedGuardId).filter((x): x is string => Boolean(x))));
  const offerIds = Array.from(new Set(shifts.flatMap((s) => s.offers.map((o) => o.guardId))));
  const people = await prisma.guard.findMany({ where: { companyId, id: { in: [...replacedIds, ...offerIds] } }, select: { id: true, firstName: true, lastName: true } });
  const nameOf = new Map(people.map((g) => [g.id, `${g.firstName} ${g.lastName}`]));
  const cfg = await coverSettings(companyId);
  const ranks = await rankEach(companyId, shifts.map((s) => ({
    shift: { id: s.id, siteId: s.siteId, start: s.startAt, end: s.endAt, breakMins: s.breakMins },
    exclude: [s.guardId ?? s.replacedGuardId].filter((x): x is string => Boolean(x)),
  })));
  const out = [];
  for (const s of shifts) {
    const r = ranks.get(s.id)!;
    const best = r.suggestions[0];
    const ranked = best ? [{ guardId: best.guardId, name: best.name, score: best.score, reasons: best.reasons, warnings: best.warnings }, ...best.alternatives.map((a) => ({ ...a, reasons: [] as string[], warnings: [] as string[] }))] : [];
    const reason = r.unfilled[0]?.reason ?? null;
    out.push({
      id: s.id, rosterId: s.rosterId, startAt: s.startAt, endAt: s.endAt, siteName: s.site.name,
      state: s.guardId ? "DECLINED" : "OPEN",
      from: s.guard ? `${s.guard.firstName} ${s.guard.lastName}` : s.replacedGuardId ? nameOf.get(s.replacedGuardId) ?? null : null,
      reason: s.guardId ? s.rejectionReason ?? "Declined" : s.coverReason,
      since: s.guardId ? s.rejectedAt : s.coverRequestedAt,
      offers: s.offers.map((o) => ({ name: nameOf.get(o.guardId) ?? "", status: o.status })),
      ranked, noneReason: reason,
    });
  }
  return NextResponse.json({ mode: cfg.mode, offerCount: cfg.offerCount, shifts: out });
}

// Request id on the response and in the logs; unexpected errors logged and reported (lib/log.ts).
export const GET = withLogging("/api/cover", get);
