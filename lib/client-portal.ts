// Pure helpers for the client portal (/client): what a client is shown about
// coverage, attendance and their roster. No database access here, so the
// API routes and the tests share one definition.

import { formatInTimeZone } from "date-fns-tz";

/** Company setting: show guard names on the client portal roster ("true"), or just "Guard". */
export const SHOW_NAMES_KEY = "client_portal_show_names";

export const REQUEST_KINDS = ["EXTRA_SHIFT", "CHANGE", "COMPLAINT", "OTHER"] as const;
export type RequestKind = (typeof REQUEST_KINDS)[number];
export const REQUEST_KIND_LABEL: Record<RequestKind, string> = {
  EXTRA_SHIFT: "Extra guard or shift",
  CHANGE: "Change to hours or duties",
  COMPLAINT: "Complaint or feedback",
  OTHER: "Something else",
};

export const REQUEST_STATUSES = ["NEW", "ACKNOWLEDGED", "DONE", "DECLINED"] as const;
export type RequestStatus = (typeof REQUEST_STATUSES)[number];

const HOUR = 3_600_000;
const round2 = (n: number) => Math.round(n * 100) / 100;

/** Shifts a client never ordered or that were called off. */
export const NOT_DELIVERABLE = ["CANCELLED", "REJECTED"];

export interface AttendanceShift {
  startAt: Date;
  endAt: Date;
  breakMins: number;
  status: string;
  tsStatus: string;
  clockInAt: Date | null;
  clockOutAt: Date | null;
  workedStart: Date | null;
  workedEnd: Date | null;
}

export type ActualSource = "TIMESHEET" | "CLOCK" | "NONE";

/**
 * When the guard actually worked. An approved timesheet's worked times win
 * (falling back to the rostered times it was approved against, as payroll
 * does); otherwise the raw clock-in and clock-out; otherwise nothing.
 */
export function shiftActual(s: AttendanceShift): { start: Date | null; end: Date | null; source: ActualSource } {
  if (s.tsStatus === "APPROVED") return { start: s.workedStart ?? s.startAt, end: s.workedEnd ?? s.endAt, source: "TIMESHEET" };
  if (s.clockInAt) return { start: s.clockInAt, end: s.clockOutAt, source: "CLOCK" };
  return { start: null, end: null, source: "NONE" };
}

/** Hours between two times less an unpaid break, never negative. */
export function spanHours(start: Date, end: Date, breakMins = 0): number {
  const h = (end.getTime() - start.getTime()) / HOUR - breakMins / 60;
  return h > 0 ? round2(h) : 0;
}

export function rosteredHours(s: Pick<AttendanceShift, "startAt" | "endAt" | "breakMins">): number {
  return spanHours(s.startAt, s.endAt, s.breakMins);
}

/** Hours delivered on a shift: 0 for a no-show, a cancelled shift or one without a clock-out yet. */
export function deliveredHours(s: AttendanceShift): number {
  if (NOT_DELIVERABLE.includes(s.status) || s.status === "NO_SHOW") return 0;
  const a = shiftActual(s);
  if (!a.start || !a.end) return 0;
  return spanHours(a.start, a.end, s.breakMins);
}

export interface SiteHours { siteId: string; siteName: string; shifts: number; rostered: number; delivered: number; variance: number; pct: number | null }

/** Rostered vs delivered hours per location, largest shortfall first. */
export function summariseBySite(rows: { siteId: string; siteName: string; rostered: number; delivered: number }[]): SiteHours[] {
  const m = new Map<string, SiteHours>();
  for (const r of rows) {
    const e = m.get(r.siteId) ?? { siteId: r.siteId, siteName: r.siteName, shifts: 0, rostered: 0, delivered: 0, variance: 0, pct: null };
    e.shifts++;
    e.rostered = round2(e.rostered + r.rostered);
    e.delivered = round2(e.delivered + r.delivered);
    m.set(r.siteId, e);
  }
  return Array.from(m.values())
    .map((e) => ({ ...e, variance: round2(e.delivered - e.rostered), pct: e.rostered > 0 ? Math.round((e.delivered / e.rostered) * 1000) / 10 : null }))
    .sort((a, b) => a.variance - b.variance || a.siteName.localeCompare(b.siteName));
}

export interface CoverageShift { siteId: string; guardId: string | null; startAt: Date; endAt: Date; status: string; clockInAt: Date | null; clockOutAt: Date | null }

/**
 * Today's coverage at each location: shifts rostered today, how many are on
 * now, and how many guards are on duty (clocked in, not out) now. Mirrors the
 * counting on the Live page (lib/server/live.ts).
 */
export function coverageBySite(shifts: CoverageShift[], now: Date, todayKey: string, tz: string) {
  const t = now.getTime();
  const out = new Map<string, { rosteredToday: number; rosteredNow: number; onDuty: number; unfilledNow: number }>();
  for (const s of shifts) {
    if (NOT_DELIVERABLE.includes(s.status)) continue;
    const c = out.get(s.siteId) ?? { rosteredToday: 0, rosteredNow: 0, onDuty: 0, unfilledNow: 0 };
    const startKey = formatInTimeZone(s.startAt, tz, "yyyy-MM-dd");
    const inProgress = s.startAt.getTime() <= t && s.endAt.getTime() > t;
    if (startKey === todayKey || inProgress) c.rosteredToday++;
    if (inProgress) {
      c.rosteredNow++;
      if (!s.guardId) c.unfilledNow++;
    }
    if (s.clockInAt && !s.clockOutAt && s.clockInAt.getTime() <= t && s.endAt.getTime() > t - 12 * HOUR) c.onDuty++;
    out.set(s.siteId, c);
  }
  return out;
}

/** Rostered hours per location per local day, keyed "yyyy-MM-dd". Shifts count on the day they start. */
export function hoursByDay(shifts: (Pick<AttendanceShift, "startAt" | "endAt" | "breakMins"> & { siteId: string; status: string })[], days: string[], tz: string) {
  const out = new Map<string, number[]>();
  const index = new Map(days.map((d, i) => [d, i]));
  for (const s of shifts) {
    if (NOT_DELIVERABLE.includes(s.status)) continue;
    const i = index.get(formatInTimeZone(s.startAt, tz, "yyyy-MM-dd"));
    if (i === undefined) continue;
    const row = out.get(s.siteId) ?? days.map(() => 0);
    row[i] = round2(row[i] + rosteredHours(s));
    out.set(s.siteId, row);
  }
  return out;
}

/** What a client is told about a shift. Never the internal workflow states. */
export function clientShiftStatus(s: { guardId: string | null; status: string; startAt: Date; endAt: Date; clockInAt: Date | null; clockOutAt: Date | null }, now: Date): "To be assigned" | "Rostered" | "Confirmed" | "On duty" | "Completed" | "Not worked" {
  if (s.status === "NO_SHOW") return "Not worked";
  if (s.clockInAt && !s.clockOutAt && s.endAt.getTime() > now.getTime() - 12 * HOUR) return "On duty";
  if (s.status === "WORKED" || s.clockOutAt) return "Completed";
  if (!s.guardId) return "To be assigned";
  if (s.status === "CONFIRMED") return "Confirmed";
  return "Rostered";
}

/** The guard as a client sees them: their name only when the company allows it. */
export function guardLabel(showNames: boolean, g: { firstName: string; lastName: string } | null): string | null {
  if (!g) return null;
  return showNames ? `${g.firstName} ${g.lastName}` : "Guard";
}

/** Minutes from an alarm triggering to a guard on scene, or null if nobody got there. */
export function responseMinutes(a: { triggeredAt: Date; onSceneAt: Date | null }): number | null {
  if (!a.onSceneAt) return null;
  return Math.max(0, Math.round((a.onSceneAt.getTime() - a.triggeredAt.getTime()) / 60_000));
}

/** Local "yyyy-MM-dd" keys for n days starting at `from`. */
export function dayKeys(from: Date, n: number, tz: string): string[] {
  // Calendar arithmetic on the local date, so daylight saving never skips or repeats a day.
  const base = new Date(`${formatInTimeZone(from, tz, "yyyy-MM-dd")}T12:00:00Z`).getTime();
  return Array.from({ length: n }, (_, i) => new Date(base + i * 86_400_000).toISOString().slice(0, 10));
}
