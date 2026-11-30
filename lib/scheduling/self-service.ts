// Pure helpers for employee self-service: open shifts, swaps, availability
// and leave. No database access, so they can be unit tested.

import { toZonedTime } from "date-fns-tz";

const pad = (n: number) => String(n).padStart(2, "0");
const H = 3_600_000;

/** yyyy-MM-dd of `d` in `tz`. */
export function localDay(d: Date, tz: string): string {
  const z = toZonedTime(d, tz);
  return `${z.getFullYear()}-${pad(z.getMonth() + 1)}-${pad(z.getDate())}`;
}

/** Paid hours of a shift (length less unpaid break). */
export function paidHours(s: { start: Date; end: Date; breakMins?: number | null }): number {
  return Math.max(0, (s.end.getTime() - s.start.getTime()) / H - (s.breakMins ?? 0) / 60);
}

export const roundHours = (h: number) => Math.round(h * 100) / 100;

/**
 * Does a shift fall on any day of an inclusive date range (yyyy-MM-dd, local)?
 * A shift counts on the day it starts and the day it finishes, the same rule
 * the conflict engine uses for leave.
 */
export function shiftTouchesDates(s: { start: Date; end: Date }, from: string, to: string, tz: string): boolean {
  const a = localDay(s.start, tz);
  const b = localDay(new Date(Math.max(s.start.getTime(), s.end.getTime() - 1)), tz);
  return a <= to && b >= from;
}

/** Days in an inclusive yyyy-MM-dd range. */
export function daysInclusive(from: string, to: string): number {
  const ms = Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`);
  return Math.round(ms / 86_400_000) + 1;
}

export interface CandidateLike {
  name: string;
  warnings: unknown[];
  /** Paid hours already rostered in the shift's week. */
  weekHours: number;
  /** Shifts worked at this site recently (familiarity). */
  siteShifts: number;
}

/**
 * Best person first: fewest warnings, then fewest hours that week (spread the
 * work), then the most experience at the site, then by name so the order is
 * stable.
 */
export function rankCandidates<T extends CandidateLike>(list: T[]): T[] {
  return [...list].sort(
    (a, b) =>
      a.warnings.length - b.warnings.length ||
      a.weekHours - b.weekHours ||
      b.siteShifts - a.siteShifts ||
      a.name.localeCompare(b.name),
  );
}

// ---------------------------------------------------------------- availability

export type DayMode = "any" | "all" | "off" | "hours";
export interface DayPattern { dayOfWeek: number; mode: DayMode; start?: string | null; end?: string | null }
export interface AvailabilityRow { kind: string; dayOfWeek: number | null; date: string | null; startTime: string | null; endTime: string | null; note?: string | null }
export interface AvailabilityView { weekly: DayPattern[]; dates: { date: string; note: string | null }[] }

export const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"] as const;
export const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

/**
 * The weekly editor's seven days -> Availability rows. "any" (no preference)
 * stores nothing; "all" stores an all-day AVAILABLE row; "off" an all-day
 * UNAVAILABLE row; "hours" an AVAILABLE window (may cross midnight).
 */
export function patternToRows(days: DayPattern[]): Omit<AvailabilityRow, "date">[] {
  const out: Omit<AvailabilityRow, "date">[] = [];
  for (const d of days) {
    if (d.mode === "all") out.push({ kind: "AVAILABLE", dayOfWeek: d.dayOfWeek, startTime: null, endTime: null });
    else if (d.mode === "off") out.push({ kind: "UNAVAILABLE", dayOfWeek: d.dayOfWeek, startTime: null, endTime: null });
    else if (d.mode === "hours" && d.start && d.end) out.push({ kind: "AVAILABLE", dayOfWeek: d.dayOfWeek, startTime: d.start, endTime: d.end });
  }
  return out;
}

/** Availability rows -> the editor's view (seven days, Sunday first, plus one-off unavailable dates from `today`). */
export function rowsToView(rows: AvailabilityRow[], today: string): AvailabilityView {
  const weekly: DayPattern[] = DAY_NAMES.map((_, dow) => {
    const forDay = rows.filter((r) => r.date === null && r.dayOfWeek === dow);
    if (forDay.some((r) => r.kind === "UNAVAILABLE" && !r.startTime)) return { dayOfWeek: dow, mode: "off" };
    const win = forDay.find((r) => r.kind === "AVAILABLE" && r.startTime && r.endTime);
    if (win) return { dayOfWeek: dow, mode: "hours", start: win.startTime, end: win.endTime };
    if (forDay.some((r) => r.kind === "AVAILABLE")) return { dayOfWeek: dow, mode: "all" };
    return { dayOfWeek: dow, mode: "any" };
  });
  const dates = rows
    .filter((r) => r.date && r.date >= today && r.kind === "UNAVAILABLE")
    .map((r) => ({ date: r.date as string, note: r.note ?? null }))
    .sort((a, b) => a.date.localeCompare(b.date));
  return { weekly, dates };
}

/** Short summary for the admin page, e.g. "Mon–Fri all day · Sat 06:00–14:00 · Sun unavailable". */
export function describeWeekly(weekly: DayPattern[]): string {
  const parts = weekly.filter((d) => d.mode !== "any").map((d) => {
    const n = DAY_NAMES[d.dayOfWeek].slice(0, 3);
    return d.mode === "all" ? `${n} any time` : d.mode === "off" ? `${n} unavailable` : `${n} ${d.start}–${d.end}`;
  });
  return parts.length ? parts.join(" · ") : "No weekly pattern set";
}

// ---------------------------------------------------------------- messages

/** "Sat 5 Dec 18:00–02:00" in the company's timezone. */
export function shiftLabel(start: Date, end: Date, tz: string): string {
  const s = toZonedTime(start, tz);
  const e = toZonedTime(end, tz);
  const days = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  return `${days[s.getDay()]} ${s.getDate()} ${months[s.getMonth()]} ${pad(s.getHours())}:${pad(s.getMinutes())}–${pad(e.getHours())}:${pad(e.getMinutes())}`;
}

export const LEAVE_TYPES = ["ANNUAL", "PERSONAL", "UNPAID", "LONG_SERVICE", "OTHER"] as const;
export const LEAVE_LABEL: Record<string, string> = {
  ANNUAL: "Annual leave", PERSONAL: "Personal / carer's leave", UNPAID: "Unpaid leave", LONG_SERVICE: "Long service leave", OTHER: "Other",
};
