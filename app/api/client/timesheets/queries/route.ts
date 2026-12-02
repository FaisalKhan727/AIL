import { NextResponse } from "next/server";
import { z } from "zod";
import { formatInTimeZone, fromZonedTime } from "date-fns-tz";
import { prisma } from "@/lib/prisma";
import { jsonError } from "@/lib/api";
import { hit } from "@/lib/rate-limit";
import { shiftActual } from "@/lib/client-portal";
import { approvable, nextApproval, proposedTimes } from "@/lib/client-timesheets";
import { audit } from "@/lib/server/audit";
import { guarded, portalScope, requireClientSection } from "@/lib/server/client-portal";
import { clientShiftSelect, currentClientStatus, querySelect, textManagers } from "@/lib/server/client-timesheets";

/** The client's hours queries, newest first, with what was decided. */
export async function GET() {
  const auth = await requireClientSection("timesheets");
  if ("error" in auth) return auth.error;
  return guarded(async () => {
    const scope = await portalScope(auth);
    const rows = await prisma.clientHoursQuery.findMany({
      where: { companyId: auth.companyId, clientId: auth.clientId, shift: { siteId: { in: scope.siteIds } } },
      select: { ...querySelect, shift: { select: { startAt: true, siteId: true } } },
      orderBy: { createdAt: "desc" },
      take: 200,
    });
    const site = new Map(scope.sites.map((s) => [s.id, s.name]));
    return NextResponse.json({
      queries: rows.map(({ shift, createdByClientUserId: _u, ...q }) => ({ ...q, shiftStart: shift.startAt, siteName: site.get(shift.siteId) ?? "" })),
    });
  });
}

const LOCAL = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/;
const schema = z.object({
  shiftId: z.string().min(1).max(40),
  /** Local date-times in the security company's timezone ("yyyy-MM-ddTHH:mm"). */
  start: z.string().regex(LOCAL).nullish(),
  end: z.string().regex(LOCAL).nullish(),
  breakMins: z.coerce.number().int().min(0).max(600).nullish(),
  reason: z.string().trim().min(5, "Say why the hours should change.").max(1000, "Keep it under 1,000 characters."),
});

/**
 * The client asks for a worked shift's hours to be adjusted: proposed start,
 * finish and/or break, and why. The shift shows as "Adjustment requested"
 * until the office answers, and the on-call contacts are texted.
 */
export async function POST(req: Request) {
  const auth = await requireClientSection("timesheets");
  if ("error" in auth) return auth.error;
  if (!(await hit(`client-hours-query:${auth.userId}`, 30, 60 * 60_000)).ok) return jsonError("You've sent a lot of requests in a short time. Try again later, or call us.", 429);
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return jsonError(parsed.error.issues[0]?.message || "Check the form and try again.", 400);
  const d = parsed.data;
  return guarded(async () => {
    const scope = await portalScope(auth);
    const now = new Date();
    const s = await prisma.shift.findFirst({
      where: { id: d.shiftId, companyId: auth.companyId, siteId: { in: scope.siteIds }, guardId: { not: null } },
      select: { ...clientShiftSelect, rosterId: true },
    });
    if (!s) return jsonError("not found", 404);
    if (!approvable(s, now)) return jsonError("You can ask for an adjustment once the shift has been worked.", 409);
    if (s.invoiceId) return jsonError("This shift has already been invoiced. Contact us about the invoice instead.", 409);
    const next = nextApproval(currentClientStatus(s), "query");
    if ("error" in next) return jsonError(next.error, 409);

    const toUtc = (v: string | null | undefined) => (v ? fromZonedTime(`${v}:00`, scope.tz) : null);
    const proposedStart = toUtc(d.start);
    const proposedEnd = toUtc(d.end);
    const proposedBreakMins = d.breakMins ?? null;
    const a = shiftActual(s);
    const cur = { start: a.start ?? s.startAt, end: a.end ?? s.endAt, breakMins: s.breakMins };
    const t = proposedTimes({ proposedStart, proposedEnd, proposedBreakMins }, cur);
    const same = t.start.getTime() === cur.start.getTime() && t.end.getTime() === cur.end.getTime() && t.breakMins === cur.breakMins;
    if (same) return jsonError("Those are the hours we already have. Change the start, finish or break.", 400);
    if (t.end <= t.start) return jsonError("The finish must be after the start.", 400);
    if (t.end.getTime() - t.start.getTime() > 24 * 3_600_000) return jsonError("A shift can't be longer than 24 hours.", 400);
    if (t.breakMins * 60_000 >= t.end.getTime() - t.start.getTime()) return jsonError("The break is longer than the shift.", 400);

    const q = await prisma.$transaction(async (tx) => {
      if (await tx.clientHoursQuery.count({ where: { shiftId: s.id, status: "OPEN" } })) return null;
      const row = await tx.clientHoursQuery.create({
        data: {
          // The full set of hours the client saw and proposed, so accepting applies exactly that.
          companyId: auth.companyId, clientId: auth.clientId, shiftId: s.id, proposedStart: t.start, proposedEnd: t.end, proposedBreakMins: t.breakMins, reason: d.reason,
          createdByClientUserId: auth.userId, createdByName: auth.name.slice(0, 120),
        },
        select: querySelect,
      });
      await tx.clientShiftApproval.upsert({
        where: { shiftId: s.id },
        create: { companyId: auth.companyId, clientId: auth.clientId, shiftId: s.id, status: next.status },
        update: { status: next.status, approvedAt: null, approvedByClientUserId: null, approvedByName: null, approvedStart: null, approvedEnd: null, approvedBreakMins: null },
      });
      return row;
    });
    if (!q) return jsonError("There's already an open request to adjust this shift.", 409);

    const siteName = scope.sites.find((x) => x.id === s.siteId)?.name ?? "a location";
    const hm = (x: Date) => formatInTimeZone(x, scope.tz, "HH:mm");
    const day = formatInTimeZone(s.startAt, scope.tz, "EEE d MMM");
    await audit({
      companyId: auth.companyId, actorType: "CLIENT", actorId: auth.userId, actorName: auth.name,
      action: "client_timesheet.query_raised", targetType: "SHIFT", targetId: s.id,
      summary: `${scope.client.name} asked to adjust ${siteName} on ${day} to ${hm(t.start)}–${hm(t.end)}, ${t.breakMins} min break`,
      meta: { queryId: q.id, clientId: auth.clientId, before: { start: cur.start, end: cur.end, breakMins: cur.breakMins }, proposed: { start: t.start, end: t.end, breakMins: t.breakMins } },
    });
    await textManagers(auth.companyId, `Vigilo: ${scope.client.name} asked to adjust the hours for ${siteName} on ${day} to ${hm(t.start)}–${hm(t.end)}. See Requests > Client queries.`, `client-query:${q.id}`);
    const { createdByClientUserId: _u, ...out } = q;
    return NextResponse.json(out, { status: 201 });
  });
}
