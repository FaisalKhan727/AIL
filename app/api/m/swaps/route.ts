import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { jsonError, requireGuard } from "@/lib/api";
import { checkShifts, conflictGate } from "@/lib/server/conflicts";
import { logChanges } from "@/lib/server/shift-history";
import { trySms } from "@/lib/server/ops";
import { getPaySettings } from "@/lib/server/payroll";
import { guardName } from "@/lib/server/self-service";
import { shiftLabel } from "@/lib/scheduling/self-service";

const DAY = 86_400_000;
const shiftSelect = { id: true, siteId: true, startAt: true, endAt: true, breakMins: true, guardId: true, site: { select: { name: true } } } as const;

async function names(ids: (string | null)[]) {
  const list = Array.from(new Set(ids.filter((x): x is string => Boolean(x))));
  const rows = list.length ? await prisma.guard.findMany({ where: { id: { in: list } }, select: { id: true, firstName: true, lastName: true } }) : [];
  const m = new Map(rows.map((g) => [g.id, `${g.firstName} ${g.lastName}`]));
  return (id: string | null) => (id ? m.get(id) ?? "A colleague" : null);
}

// Swap requests this employee made or accepted, and ones they can accept.
export async function GET() {
  const auth = await requireGuard();
  if ("error" in auth) return auth.error;
  const { companyId, guardId } = auth;
  const now = new Date();

  const [mine, incoming] = await Promise.all([
    prisma.shiftSwap.findMany({
      where: {
        companyId,
        OR: [{ fromGuardId: guardId }, { toGuardId: guardId, status: { in: ["ACCEPTED", "APPROVED"] } }],
        AND: [{ OR: [{ status: { in: ["REQUESTED", "ACCEPTED"] } }, { createdAt: { gte: new Date(now.getTime() - 30 * DAY) } }] }],
      },
      orderBy: { createdAt: "desc" },
      take: 30,
      include: { shift: { select: shiftSelect } },
    }),
    prisma.shiftSwap.findMany({
      where: { companyId, status: "REQUESTED", fromGuardId: { not: guardId }, OR: [{ toGuardId: guardId }, { toGuardId: null }], shift: { startAt: { gt: now } } },
      orderBy: { createdAt: "asc" },
      take: 50,
      include: { shift: { select: shiftSelect } },
    }),
  ]);
  const checks = await checkShifts(
    companyId,
    incoming.map((s) => ({ id: s.shift.id, guardId, siteId: s.shift.siteId, start: s.shift.startAt, end: s.shift.endAt, breakMins: s.shift.breakMins })),
    { independent: true },
  );
  const name = await names([...mine.flatMap((s) => [s.fromGuardId, s.toGuardId]), ...incoming.map((s) => s.fromGuardId)]);
  const shiftOut = (s: (typeof mine)[number]["shift"]) => ({ id: s.id, startAt: s.startAt, endAt: s.endAt, site: s.site });

  return NextResponse.json({
    mine: mine.map((s) => ({
      id: s.id, status: s.status, reason: s.reason, createdAt: s.createdAt,
      role: s.fromGuardId === guardId ? "from" : "to",
      fromName: name(s.fromGuardId), toName: name(s.toGuardId),
      shift: shiftOut(s.shift),
    })),
    incoming: incoming
      .map((s, i) => ({ s, c: checks[i] }))
      // Open-to-anyone requests only show to people who could actually take them.
      .filter(({ s, c }) => s.toGuardId === guardId || !c.some((x) => x.severity === "block"))
      .map(({ s, c }) => ({
        id: s.id, reason: s.reason, createdAt: s.createdAt, named: s.toGuardId === guardId,
        fromName: name(s.fromGuardId),
        shift: shiftOut(s.shift),
        blocked: c.filter((x) => x.severity === "block").map((x) => x.message),
        warnings: c.filter((x) => x.severity === "warn").map((x) => x.message),
      })),
  });
}

const createSchema = z.object({
  shiftId: z.string().min(1).max(64),
  toGuardId: z.string().min(1).max(64).nullish(),
  reason: z.string().trim().max(300).nullish(),
});

// Ask to swap one of my confirmed, future shifts with a named colleague or anyone.
export async function POST(req: Request) {
  const auth = await requireGuard();
  if ("error" in auth) return auth.error;
  const { companyId, guardId } = auth;
  const parsed = createSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return jsonError("Something went wrong with that request. Refresh and try again.", 400);
  const { shiftId, reason } = parsed.data;
  const toGuardId = parsed.data.toGuardId ?? null;
  const now = new Date();

  const shift = await prisma.shift.findFirst({
    where: { id: shiftId, roster: { companyId }, guardId, status: "CONFIRMED", startAt: { gt: now }, clockInAt: null },
    select: { ...shiftSelect, rosterId: true },
  });
  if (!shift) return jsonError("You can only swap a confirmed shift of yours that hasn't started.", 404);
  const open = await prisma.shiftSwap.findFirst({ where: { companyId, shiftId, status: { in: ["REQUESTED", "ACCEPTED"] } } });
  if (open) return jsonError("You've already asked to swap this shift.", 409);

  let colleague: { id: string; firstName: string; lastName: string; phone: string } | null = null;
  if (toGuardId) {
    if (toGuardId === guardId) return jsonError("Choose a colleague, not yourself.", 400);
    colleague = await prisma.guard.findFirst({ where: { id: toGuardId, companyId, active: true }, select: { id: true, firstName: true, lastName: true, phone: true } });
    if (!colleague) return jsonError("That colleague can't be found.", 404);
    const gate = await conflictGate(companyId, [{ id: shift.id, guardId: colleague.id, siteId: shift.siteId, start: shift.startAt, end: shift.endAt, breakMins: shift.breakMins }]);
    if (gate.error) return jsonError(`${colleague.firstName} can't take this shift. Choose someone else or ask anyone.`, 409);
  }

  const swap = await prisma.shiftSwap.create({ data: { companyId, shiftId, fromGuardId: guardId, toGuardId, reason: reason || null } });
  const me = await guardName(guardId);
  const { tz } = await getPaySettings(companyId);
  const label = `${shift.site.name} ${shiftLabel(shift.startAt, shift.endAt, tz)}`;
  await logChanges(companyId, `${me} (staff app)`, [{
    shiftId, rosterId: shift.rosterId, action: "SWAP",
    summary: colleague ? `${me} asked ${colleague.firstName} ${colleague.lastName} to swap` : `${me} asked anyone to take this shift`,
  }]);
  if (colleague) await trySms(colleague.phone, `${me} has asked you to take their shift: ${label}. Open the Vigilo app to accept or decline.`, colleague.id);
  return NextResponse.json({ id: swap.id, status: swap.status });
}
