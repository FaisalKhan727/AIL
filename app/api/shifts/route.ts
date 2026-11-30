import { NextResponse } from "next/server";
import { toZonedTime } from "date-fns-tz";
import { prisma } from "@/lib/prisma";
import { jsonError, requireAdmin } from "@/lib/api";
import { shiftCreateSchema, shiftBatchCreateSchema } from "@/lib/validators";
import { generateConfirmCode } from "@/lib/codes";
import { APP_TZ } from "@/lib/date";
import { conflictGate } from "@/lib/server/conflicts";
import { logChanges } from "@/lib/server/shift-history";
import { actorName } from "@/lib/server/crud";
import { emitShifts } from "@/lib/server/platform-events";

const DAY_MS = 86_400_000;
const DOW_INDEX: Record<string, number> = {
  SUN: 0, MON: 1, TUE: 2, WED: 3, THU: 4, FRI: 5, SAT: 6,
};

async function newConfirmCode(): Promise<string> {
  for (let i = 0; i < 25; i++) {
    const code = generateConfirmCode();
    const exists = await prisma.shift.findUnique({ where: { confirmCode: code } });
    if (!exists) return code;
  }
  throw new Error("Failed to generate unique confirm code");
}

/**
 * Expand a base shift into all calendar occurrences described by a recurrence
 * rule. Duration is preserved from the base shift, so midnight-crossing shifts
 * keep their length (e.g. 19:00 -> 08:00 next day stays 13h on every repeat).
 *
 * Day-of-week comparison is done in the company's timezone so a Tuesday in
 * Melbourne is still Tuesday even when the UTC clock has rolled to Wednesday.
 */
function expandRecurrence(
  baseStart: Date,
  baseEnd: Date,
  daysOfWeek: string[],
  untilDateStr: string,
  tz: string,
): { startAt: Date; endAt: Date }[] {
  const allowed = new Set(
    daysOfWeek
      .map((d) => DOW_INDEX[d.toUpperCase()])
      .filter((n): n is number => n !== undefined),
  );
  if (allowed.size === 0) return [];

  const baseStartLocal = toZonedTime(baseStart, tz);
  const baseStartDate = new Date(
    baseStartLocal.getFullYear(),
    baseStartLocal.getMonth(),
    baseStartLocal.getDate(),
  );
  const [uy, um, ud] = untilDateStr.split("-").map(Number);
  const untilDate = new Date(uy, um - 1, ud);
  if (untilDate.getTime() < baseStartDate.getTime()) return [];

  const duration = baseEnd.getTime() - baseStart.getTime();
  const occurrences: { startAt: Date; endAt: Date }[] = [];

  for (
    let cursor = new Date(baseStartDate);
    cursor.getTime() <= untilDate.getTime();
    cursor = new Date(cursor.getTime() + DAY_MS)
  ) {
    const dayOffset = Math.round(
      (cursor.getTime() - baseStartDate.getTime()) / DAY_MS,
    );
    const cursorInTz = toZonedTime(
      new Date(baseStart.getTime() + dayOffset * DAY_MS),
      tz,
    );
    if (!allowed.has(cursorInTz.getDay())) continue;
    occurrences.push({
      startAt: new Date(baseStart.getTime() + dayOffset * DAY_MS),
      endAt: new Date(baseStart.getTime() + dayOffset * DAY_MS + duration),
    });
  }
  return occurrences;
}

async function getCompanyTz(companyId: string): Promise<string> {
  const row = await prisma.setting.findUnique({
    where: { companyId_key: { companyId, key: "timezone" } },
  });
  return row?.value || APP_TZ;
}

export async function POST(req: Request) {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;

  const body = await req.json().catch(() => null);
  if (!body || typeof body !== "object") return jsonError("invalid body", 400);

  const isBatch = Array.isArray((body as { guardIds?: unknown }).guardIds);
  const parsed = isBatch
    ? shiftBatchCreateSchema.safeParse(body)
    : shiftCreateSchema.safeParse(body);
  if (!parsed.success) return jsonError("validation", 400, parsed.error.flatten());

  const data = parsed.data;
  const baseStart = new Date(data.startAt);
  const baseEnd = new Date(data.endAt);
  if (baseEnd <= baseStart) return jsonError("end must be after start", 400);

  const roster = await prisma.roster.findFirst({
    where: { id: data.rosterId, companyId: auth.companyId },
  });
  if (!roster) return jsonError("roster not found", 404);

  const siteOk = await prisma.site.findFirst({
    where: { id: data.siteId, companyId: auth.companyId },
  });
  if (!siteOk) return jsonError("site not in this company", 400);

  const single = data as { guardId?: string | null; headcount?: number; templateId?: string | null };
  // An open shift (no guard) can be created several times over for headcount.
  const guardIds: (string | null)[] = isBatch
    ? (data as { guardIds: string[] }).guardIds
    : single.guardId ? [single.guardId] : Array(single.headcount ?? 1).fill(null);

  const dedupedGuardIds = guardIds.every((g) => g === null) ? guardIds : Array.from(new Set(guardIds));
  const named = dedupedGuardIds.filter((g): g is string => Boolean(g));
  const guards = await prisma.guard.findMany({
    where: { id: { in: named }, companyId: auth.companyId },
  });
  if (guards.length !== named.length) {
    return jsonError("one or more guards are not in this company", 400);
  }
  const templateId = !isBatch && single.templateId
    ? (await prisma.shiftTemplate.findFirst({ where: { id: single.templateId, site: { companyId: auth.companyId } }, select: { id: true } }))?.id ?? null
    : null;

  const recurrence = !isBatch ? (data as { recurrence?: { daysOfWeek: string[]; untilDate: string } }).recurrence : undefined;
  let occurrences: { startAt: Date; endAt: Date }[] = [{ startAt: baseStart, endAt: baseEnd }];
  if (recurrence) {
    const tz = await getCompanyTz(auth.companyId);
    occurrences = expandRecurrence(
      baseStart,
      baseEnd,
      recurrence.daysOfWeek,
      recurrence.untilDate,
      tz,
    );
    if (occurrences.length === 0) {
      return jsonError("recurrence produced zero occurrences (check days and until date)", 400);
    }
  }

  // One conflict check for every new shift: double-booking, leave, site and
  // licence requirements block; short rest, overtime, availability warn.
  // Licence blocks can be overridden with a reason, which is kept on the shift.
  const override = (data as { complianceOverride?: string }).complianceOverride?.trim() || null;
  let notes = data.notes;
  const placed = dedupedGuardIds.flatMap((guardId) => occurrences.map((o) => ({ guardId, siteId: data.siteId, start: o.startAt, end: o.endAt })));
  const gate = await conflictGate(auth.companyId, placed, override);
  if (gate.error) return jsonError(gate.needsOverride ? `${gate.error} Add an override reason to roster anyway.` : gate.error, 409, { conflicts: gate.results.flat() });
  if (gate.licenceOverridden) {
    const stamp = `[Licence override by ${auth.session.user.name || "admin"}: ${override}]`;
    notes = notes ? `${notes}\n${stamp}` : stamp;
  }

  const createdShifts: { id: string; guardId: string | null; startAt: Date; endAt: Date }[] = [];

  for (const guardId of dedupedGuardIds) {
    for (const occ of occurrences) {
      const code = await newConfirmCode();
      const shift = await prisma.shift.create({
        data: {
          rosterId: data.rosterId,
          companyId: auth.companyId,
          guardId,
          siteId: data.siteId,
          templateId,
          startAt: occ.startAt,
          endAt: occ.endAt,
          role: data.role,
          notes,
          confirmCode: code,
        },
      });
      createdShifts.push({ id: shift.id, guardId, startAt: shift.startAt, endAt: shift.endAt });
    }
  }

  await logChanges(auth.companyId, actorName(auth), createdShifts.map((s) => ({
    shiftId: s.id, rosterId: data.rosterId, action: "CREATE",
    summary: `${s.guardId ? guards.find((g) => g.id === s.guardId)?.firstName ?? "Shift" : "Open shift"} at ${siteOk.name}`,
    after: { guardId: s.guardId, start: s.startAt, end: s.endAt },
  })));
  await emitShifts(auth.companyId, "shift.created", createdShifts.map((s) => s.id));
  return NextResponse.json(
    { count: createdShifts.length, shifts: createdShifts, warnings: gate.warnings },
    { status: 201 },
  );
}
