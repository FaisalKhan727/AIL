import { Prisma } from "@prisma/client";
import { byIds, shiftRows, sqlIn } from "@/lib/server/shift-rows";
import { wallDate } from "@/lib/tz-fast";
import { prisma } from "@/lib/prisma";
import { fromZonedTime } from "date-fns-tz";
import { APP_TZ } from "@/lib/date";
import { rulesOn, ruleVersions } from "@/lib/server/rule-sets";
import { groupByVersion } from "@/lib/payroll-versions";
import { AU_STATES, calculatePay, stateFromTz, type AuState, normaliseRules, paidMinutes, shiftGapMins, timesheetFlags, type AllowanceClaim, type PayFrequency, type PayRules } from "@/lib/payroll";

export interface PaySettings {
  rules: PayRules;
  frequency: PayFrequency;
  anchor: string; // yyyy-MM-dd that started a pay period
  tz: string;
  homeState: AuState;
}

const DEFAULT_ANCHOR = "2026-01-05"; // a Monday

export async function getPaySettings(companyId: string): Promise<PaySettings> {
  const rows = await prisma.setting.findMany({
    where: { companyId, key: { in: ["pay_rules", "pay_frequency", "pay_anchor", "timezone", "home_state"] } },
  });
  const v = Object.fromEntries(rows.map((r) => [r.key, r.value]));
  let parsed: unknown = {};
  try { parsed = v.pay_rules ? JSON.parse(v.pay_rules) : {}; } catch { /* fall back to defaults */ }
  return {
    // The approved version in force today (see lib/server/rule-sets.ts).
    rules: await rulesOn(companyId).catch(() => normaliseRules(parsed)),
    frequency: v.pay_frequency === "FORTNIGHTLY" ? "FORTNIGHTLY" : "WEEKLY",
    anchor: /^\d{4}-\d{2}-\d{2}$/.test(v.pay_anchor ?? "") ? v.pay_anchor : DEFAULT_ANCHOR,
    tz: v.timezone || APP_TZ,
    /** State for locations that don't have one set (their state-only holidays apply). */
    homeState: (AU_STATES as readonly string[]).includes(v.home_state ?? "") ? (v.home_state as AuState) : stateFromTz(v.timezone || APP_TZ),
  };
}

export async function holidaySet(companyId: string): Promise<Set<string>> {
  // "yyyy-mm-dd" for holidays everywhere, "yyyy-mm-dd@VIC" for state-only ones.
  // A trailing ">HH:mm" marks a part-day holiday (e.g. Christmas Eve from 7pm).
  const rows = await prisma.publicHoliday.findMany({ where: { companyId }, select: { date: true, state: true, fromTime: true } });
  return new Set(rows.map((h) => `${h.date.toISOString().slice(0, 10)}${h.state === "ALL" ? "" : `@${h.state}`}${h.fromTime ? `>${h.fromTime}` : ""}`));
}

/** UTC instants bounding the local calendar dates [start, end] in tz. */
export function periodBounds(start: string, end: string, tz: string) {
  const from = fromZonedTime(`${start}T00:00:00`, tz);
  const next = new Date(`${end}T00:00:00.000Z`);
  next.setUTCDate(next.getUTCDate() + 1);
  const to = fromZonedTime(`${next.toISOString().slice(0, 10)}T00:00:00`, tz);
  return { from, to };
}

export const timesheetInclude = {
  guard: { select: { id: true, firstName: true, lastName: true, employmentType: true, payRate: true } },
  site: { select: { id: true, name: true, clientId: true } },
  payRun: { select: { id: true, number: true, status: true } },
  // Breaks recorded in the staff app (or kiosk), in order.
  breaks: { orderBy: { startAt: "asc" }, select: { id: true, startAt: true, endAt: true, paid: true, source: true } },
  // The employee's open "fix my times" request, if any.
  adjustments: {
    where: { status: "PENDING" }, orderBy: { createdAt: "desc" }, take: 1,
    select: { id: true, proposedStart: true, proposedEnd: true, proposedBreakMins: true, reason: true, createdAt: true },
  },
} satisfies Prisma.ShiftInclude;
type TsRow = Prisma.ShiftGetPayload<{ include: typeof timesheetInclude }>;

/**
 * Shifts matching `where` (SQL on alias s) shaped like a findMany with
 * timesheetInclude, in start order, read as plain rows with the related
 * records loaded separately: a large company's pay period is tens of
 * thousands of shifts, too many for one nested query (lib/server/shift-rows.ts).
 */
export async function loadTimesheetRows(where: Prisma.Sql): Promise<TsRow[]> {
  const rows = await shiftRows(Object.values(Prisma.ShiftScalarFieldEnum), where);
  const ids = rows.map((r) => r.id);
  const [guards, sites, runs, breaks, adjustments] = await Promise.all([
    byIds(rows.map((r) => r.guardId), (c) => prisma.guard.findMany({ where: { id: { in: c } }, select: timesheetInclude.guard.select })),
    byIds(rows.map((r) => r.siteId), (c) => prisma.site.findMany({ where: { id: { in: c } }, select: timesheetInclude.site.select })),
    byIds(rows.map((r) => r.payRunId), (c) => prisma.payRun.findMany({ where: { id: { in: c } }, select: timesheetInclude.payRun.select })),
    inChunks(ids, (c) => prisma.shiftBreak.findMany({ where: { shiftId: { in: c } }, orderBy: [{ startAt: "asc" }, { id: "asc" }], select: { ...timesheetInclude.breaks.select, shiftId: true } })),
    inChunks(ids, (c) => prisma.adjustmentRequest.findMany({ where: { shiftId: { in: c }, status: "PENDING" }, orderBy: [{ createdAt: "desc" }, { id: "asc" }], select: { ...timesheetInclude.adjustments.select, shiftId: true } })),
  ]);
  const breaksBy = groupBy(breaks, (b) => b.shiftId);
  const adjBy = groupBy(adjustments, (a) => a.shiftId);
  return rows.map((r) => ({
    ...r,
    guard: r.guardId ? guards.get(r.guardId) ?? null : null,
    site: sites.get(r.siteId)!,
    payRun: r.payRunId ? runs.get(r.payRunId) ?? null : null,
    breaks: (breaksBy.get(r.id) ?? []).map(({ shiftId: _s, ...b }) => b),
    adjustments: (adjBy.get(r.id) ?? []).slice(0, 1).map(({ shiftId: _s, ...a }) => a),
  }));
}

async function inChunks<T>(ids: string[], load: (chunk: string[]) => Promise<T[]>): Promise<T[]> {
  const out: T[] = [];
  for (let i = 0; i < ids.length; i += 10_000) out.push(...(await load(ids.slice(i, i + 10_000))));
  return out;
}
function groupBy<T>(rows: T[], key: (r: T) => string): Map<string, T[]> {
  const m = new Map<string, T[]>();
  for (const r of rows) { const k = key(r); const l = m.get(k); if (l) l.push(r); else m.set(k, [r]); }
  return m;
}

/** Effective times on a timesheet: what was worked if known, else the roster. */
export function actualTimes(s: { startAt: Date; endAt: Date; workedStart: Date | null; workedEnd: Date | null; clockOutAt: Date | null }) {
  return { start: s.workedStart ?? s.startAt, end: s.workedEnd ?? s.endAt };
}

/** Claims stored on a shift, dropping anything malformed. */
export function parseClaims(raw: unknown): AllowanceClaim[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((c): c is AllowanceClaim => !!c && typeof c === "object" && typeof (c as AllowanceClaim).code === "string" && typeof (c as AllowanceClaim).qty === "number" && (c as AllowanceClaim).qty > 0)
    .map((c) => ({ code: c.code, qty: c.qty }));
}

/** Shifts that count as worked when looking for the previous shift. */
const WORKED = { in: ["CONFIRMED", "WORKED"] };

/** When each guard's last worked shift before `before` ended (within two days). One query for everyone. */
export async function priorShiftEnds(guardIds: string[], before: Map<string, Date>): Promise<Map<string, Date>> {
  const out = new Map<string, Date>();
  const ids = guardIds.filter((g) => before.has(g));
  for (const chunk of chunks(ids, 5000)) {
    // The latest start before each guard's own cut-off, as findFirst(orderBy startAt desc) per guard did.
    const rows = await prisma.$queryRaw<{ guardId: string; startAt: Date; endAt: Date; workedStart: Date | null; workedEnd: Date | null; clockOutAt: Date | null }[]>`
      SELECT DISTINCT ON (s."guardId") s."guardId", s."startAt", s."endAt", s."workedStart", s."workedEnd", s."clockOutAt"
      FROM unnest(${chunk}::text[], ${chunk.map((g) => before.get(g)!.toISOString())}::timestamp(3)[]) AS f(gid, cutoff)
      JOIN "Shift" s ON s."guardId" = f.gid AND s.status IN ('CONFIRMED', 'WORKED')
        AND s."startAt" < f.cutoff AND s."startAt" >= f.cutoff - interval '2 days'
      ORDER BY s."guardId", s."startAt" DESC`;
    for (const r of rows) out.set(r.guardId, actualTimes(r).end);
  }
  return out;
}

const chunks = <T,>(xs: T[], n: number): T[][] => { const out: T[][] = []; for (let i = 0; i < xs.length; i += n) out.push(xs.slice(i, i + n)); return out; };

/** Attendance flags from the staff app, alongside timesheetFlags (lib/payroll.ts). */
export function attendanceFlags(s: { offSite: boolean; recordedOffline: boolean; clockInDistanceM: number | null; clockOutDistanceM: number | null }): { code: string; label: string }[] {
  const out: { code: string; label: string }[] = [];
  if (s.offSite) {
    const far = Math.max(s.clockInDistanceM ?? 0, s.clockOutDistanceM ?? 0);
    out.push({ code: "OFF_SITE", label: far ? `Clocked ${far >= 1000 ? `${Math.round(far / 100) / 10} km` : `${far} m`} from site` : "Clocked off site" });
  }
  if (s.recordedOffline) out.push({ code: "OFFLINE", label: "Recorded offline" });
  return out;
}

export function serialiseTimesheet(s: TsRow, now: Date = new Date(), ctx: { prevEnd?: Date | null; minBreakHours?: number } = {}) {
  const { start, end } = actualTimes(s);
  const gapMins = ctx.prevEnd ? shiftGapMins(ctx.prevEnd.getTime(), start.getTime()) : null;
  return {
    id: s.id,
    guardId: s.guardId,
    guardName: s.guard ? `${s.guard.firstName} ${s.guard.lastName}` : "Unassigned",
    siteName: s.site.name,
    role: s.role,
    rosteredStart: s.startAt,
    rosteredEnd: s.endAt,
    clockInAt: s.clockInAt,
    clockOutAt: s.clockOutAt,
    start,
    end,
    source: s.clockInAt ? "CLOCK" : s.workedStart ? "EDITED" : "ROSTER",
    breakMins: s.breakMins,
    hours: Math.round((paidMinutes({ start, end, breakMins: s.breakMins }) / 60) * 100) / 100,
    status: s.tsStatus,
    note: s.tsNote,
    approvedBy: s.tsApprovedBy,
    approvedAt: s.tsApprovedAt,
    flags: [...timesheetFlags(s, now, { gapMins, minBreakHours: ctx.minBreakHours, shortBreakWaived: s.shortBreakWaived }), ...attendanceFlags(s)],
    gapMins,
    shortBreakWaived: s.shortBreakWaived,
    claims: parseClaims(s.allowanceClaims),
    payRun: s.payRun,
    invoiced: Boolean(s.invoiceId),
    // Attendance detail from the staff app. breakMins above is already the
    // recorded unpaid total when breaks were recorded (set at clock-out).
    breaks: s.breaks.map((b) => ({
      id: b.id, startAt: b.startAt, endAt: b.endAt, paid: b.paid, source: b.source,
      mins: b.endAt ? Math.round((b.endAt.getTime() - b.startAt.getTime()) / 60_000) : null,
    })),
    clockInMethod: s.clockInMethod,
    clockOutMethod: s.clockOutMethod,
    clockInDistanceM: s.clockInDistanceM,
    clockOutDistanceM: s.clockOutDistanceM,
    offSite: s.offSite,
    recordedOffline: s.recordedOffline,
    pendingAdjustment: s.adjustments[0] ?? null,
  };
}

export type PayRunWithLines = Prisma.PayRunGetPayload<{ include: { lines: true } }>;

/**
 * Calculate lines for the approved, unpaid shifts handed in, grouped by guard.
 * Returns the guards that couldn't be paid (no pay rate) separately so the
 * caller can tell the admin rather than silently skipping them.
 */
export async function buildLines(companyId: string, shiftIds: string[]) {
  const settings = await getPaySettings(companyId);
  const holidays = await holidaySet(companyId);
  // Plain rows, then their employees and locations (lib/server/shift-rows.ts).
  const rows = await shiftRows(
    ["id", "guardId", "siteId", "startAt", "endAt", "workedStart", "workedEnd", "clockOutAt", "breakMins", "allowanceClaims", "shortBreakWaived"] as const,
    sqlIn(Prisma.sql`s.id`, shiftIds),
  );
  const [guardBy, siteBy] = await Promise.all([
    byIds(rows.map((r) => r.guardId), (c) => prisma.guard.findMany({ where: { id: { in: c } }, select: { id: true, firstName: true, lastName: true, payRate: true, employmentType: true, permanentNight: true, allowances: true } })),
    byIds(rows.map((r) => r.siteId), (c) => prisma.site.findMany({ where: { id: { in: c } }, select: { id: true, allowances: true, state: true } })),
  ]);
  const shifts = rows.map((r) => ({ ...r, guard: r.guardId ? guardBy.get(r.guardId) ?? null : null, site: siteBy.get(r.siteId)! }));
  const byGuard = new Map<string, typeof shifts>();
  for (const s of shifts) if (s.guardId) { const l = byGuard.get(s.guardId); if (l) l.push(s); else byGuard.set(s.guardId, [s]); }

  const firstStart = new Map<string, Date>();
  for (const [guardId, list] of byGuard) firstStart.set(guardId, new Date(Math.min(...list.map((s) => actualTimes(s).start.getTime()))));
  const prior = await priorShiftEnds(Array.from(byGuard.keys()), firstStart);

  const versions = await ruleVersions(companyId);
  const lines: Prisma.PayRunLineCreateManyPayRunInput[] = [];
  const missingRate: string[] = [];
  for (const [guardId, list] of byGuard) {
    const g = list[0].guard!;
    const rate = g.payRate ? Number(g.payRate) : 0;
    if (!rate) { missingRate.push(`${g.firstName} ${g.lastName}`); continue; }
    // Each shift is paid under the approved rule version in force on its
    // (local) start date; a period that spans a change is split.
    const pay = groupByVersion(versions, list, (s) => wallDate(actualTimes(s).start, settings.tz)).flatMap((grp) => calculatePay(
      grp.items.map((s) => ({
        id: s.id,
        ...actualTimes(s),
        breakMins: s.breakMins,
        claims: parseClaims(s.allowanceClaims),
        siteAllowances: s.site.allowances,
        shortBreakWaived: s.shortBreakWaived,
        state: s.site.state ?? settings.homeState,
      })),
      { employmentType: g.employmentType, baseRate: rate, permanentNight: g.permanentNight, allowances: g.allowances },
      grp.version?.rules ?? settings.rules,
      holidays,
      settings.tz,
      { priorEnd: prior.get(guardId) },
    ));
    for (const l of pay) {
      if (l.allowance) {
        lines.push({
          guardId,
          shiftId: l.shiftId,
          workDate: new Date(`${l.workDate}T00:00:00.000Z`),
          category: "ALLOWANCE",
          hours: l.allowance.units, // units of the allowance (shifts, hours, km, meals)
          baseRate: l.allowance.rate,
          multiplier: 1,
          amount: l.amount,
          superable: l.superable,
          note: l.allowance.name,
          code: l.allowance.code,
        });
        continue;
      }
      lines.push({
        guardId,
        shiftId: l.shiftId,
        workDate: new Date(`${l.workDate}T00:00:00.000Z`),
        category: l.category,
        hours: Math.round((l.minutes / 60) * 10000) / 10000,
        baseRate: rate,
        multiplier: l.multiplier,
        amount: l.amount,
        superable: l.superable,
      });
    }
  }
  return { lines, missingRate, settings };
}
