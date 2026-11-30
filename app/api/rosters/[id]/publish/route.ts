import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { jsonError, requireAdmin } from "@/lib/api";
import { queueRosterSms } from "@/lib/sms/dispatch";
import { checkShifts } from "@/lib/server/conflicts";
import { logChanges } from "@/lib/server/shift-history";
import { actorName } from "@/lib/server/crud";
import { withLogging } from "@/lib/log";

async function post(_req: Request, { params }: { params: { id: string } }) {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;

  const roster = await prisma.roster.findFirst({
    where: { id: params.id, companyId: auth.companyId },
    include: { shifts: true },
  });
  if (!roster) return jsonError("not found", 404);

  // Validation: no shifts in the past, no overlapping shifts per guard.
  // Both checks only look at shifts this call would actually dispatch SMS
  // for (PENDING, assigned, not yet sent) — a roster accumulates CONFIRMED /
  // WORKED / CANCELLED shifts from earlier in the week as time passes, and
  // those shouldn't block publishing newly-added shifts later in the week.
  const now = new Date();
  const dispatchable = roster.shifts.filter((s) => s.status === "PENDING" && s.guardId && !s.publishedAt);
  const past = dispatchable.filter((s) => s.startAt < now);
  if (past.length > 0) {
    return jsonError("cannot publish: some shifts start in the past", 400, {
      shifts: past.map((s) => s.id),
    });
  }

  // Overlap check: only statuses that represent the guard actually being
  // scheduled for that time count. CANCELLED and REJECTED shifts don't
  // occupy the guard's time, so they shouldn't produce a false conflict
  // that blocks publishing forever.
  const OCCUPYING = new Set(["PENDING", "CONFIRMED", "WORKED", "NO_SHOW"]);
  const byGuard = new Map<string, { id: string; startAt: Date; endAt: Date }[]>();
  for (const s of roster.shifts) {
    if (!s.guardId || !OCCUPYING.has(s.status)) continue; // unassigned or non-occupying shifts can't conflict
    const list = byGuard.get(s.guardId) ?? [];
    list.push({ id: s.id, startAt: s.startAt, endAt: s.endAt });
    byGuard.set(s.guardId, list);
  }
  const conflicts: { guardId: string; shiftIds: string[] }[] = [];
  for (const [guardId, list] of byGuard) {
    list.sort((a, b) => a.startAt.getTime() - b.startAt.getTime());
    for (let i = 1; i < list.length; i++) {
      if (list[i].startAt < list[i - 1].endAt) {
        conflicts.push({ guardId, shiftIds: [list[i - 1].id, list[i].id] });
      }
    }
  }
  if (conflicts.length > 0) {
    return jsonError("cannot publish: overlapping shifts detected", 400, { conflicts });
  }

  // Never publish with unresolved mandatory conflicts (leave, double-booking
  // across rosters, site licence requirements, licence blocks without a
  // recorded override). Warnings don't stop publishing.
  const results = await checkShifts(auth.companyId, dispatchable.map((s) => ({ id: s.id, guardId: s.guardId, siteId: s.siteId, start: s.startAt, end: s.endAt, breakMins: s.breakMins })));
  const blocking = results.flatMap((r, i) => r.filter((c) => c.severity === "block" && !(c.code === "LICENCE" && (dispatchable[i].notes ?? "").includes("[Licence override"))).map((c) => ({ shiftId: dispatchable[i].id, ...c })));
  if (blocking.length > 0) {
    return jsonError(`Can't publish yet: ${blocking.length} problem${blocking.length === 1 ? "" : "s"} to resolve. ${Array.from(new Set(blocking.map((b) => b.message))).slice(0, 3).join(" ")}`, 409, { conflicts: blocking });
  }

  await prisma.roster.update({
    where: { id: params.id },
    data: { status: "PUBLISHED", publishedAt: new Date() },
  });
  await logChanges(auth.companyId, actorName(auth), [{ rosterId: roster.id, action: "PUBLISH", summary: `Published ${dispatchable.length} shift${dispatchable.length === 1 ? "" : "s"}` }]);

  // "Publish all" sends only to shifts that have not been sent yet. The
  // texts are queued (one job per employee) and go out in the background;
  // each shift is marked sent once its text has gone, and failures are
  // retried and show in the SMS log.
  const queued = await queueRosterSms(params.id, auth.companyId, { onlyUnpublished: true });

  return NextResponse.json({
    ok: true,
    sent: queued,
    queued,
    failedCount: 0,
    failed: [],
  });
}

// Request id on the response and in the logs; unexpected errors logged and reported (lib/log.ts).
export const POST = withLogging("/api/rosters/[id]/publish", post);
