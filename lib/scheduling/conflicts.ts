// Scheduling conflict checks. Pure: give it the shift being placed and what
// is already known about the employee, and it returns what's wrong.
//
// "block" means the shift can't be saved that way (double-booked, on approved
// leave, not licensed for the site, inactive). "warn" means it can, but the
// manager should know (short rest, overtime, over their hours, unavailable,
// pending leave, licence expiring). The licence gate keeps its existing
// company setting: when compliance blocking is off, licence problems warn.

import { toZonedTime } from "date-fns-tz";
import { guardCompliance, licenceType, type LicenceLike } from "@/lib/licences";

export type Severity = "block" | "warn";
export type ConflictCode =
  | "INVALID_TIMES" | "INACTIVE" | "OVERLAP" | "LEAVE" | "LEAVE_PENDING" | "UNAVAILABLE" | "OUTSIDE_AVAILABILITY"
  | "REST_GAP" | "LONG_SHIFT" | "WEEKLY_OVERTIME" | "MAX_HOURS" | "LICENCE" | "SITE_LICENCE";

export interface Conflict { code: ConflictCode; severity: Severity; message: string }

export interface PlacedShift { id?: string; guardId: string | null; siteId: string; start: Date; end: Date; breakMins?: number }

export interface EmployeeContext {
  id: string;
  name: string;
  active: boolean;
  maxWeeklyHours: number | null;
  /** The employee's other shifts near this one (any roster), excluding cancelled and rejected. */
  shifts: { id: string; start: Date; end: Date; breakMins: number; siteName: string }[];
  licences: LicenceLike[];
  availability: { kind: string; dayOfWeek: number | null; date: string | null; startTime: string | null; endTime: string | null }[];
  leave: { status: string; type: string; startDate: string; endDate: string }[];
}

export interface CheckRules {
  minBreakHours: number;
  weeklyOtHours: number;
  /** Company setting: licence problems block (true) or only warn. */
  complianceBlock: boolean;
  tz: string;
}

const H = 3_600_000;
const pad = (n: number) => String(n).padStart(2, "0");
const localDate = (d: Date, tz: string) => { const z = toZonedTime(d, tz); return `${z.getFullYear()}-${pad(z.getMonth() + 1)}-${pad(z.getDate())}`; };
const localMins = (d: Date, tz: string) => { const z = toZonedTime(d, tz); return z.getHours() * 60 + z.getMinutes(); };
const hm = (s: string) => { const [h, m] = s.split(":").map(Number); return h * 60 + m; };
const fmtH = (n: number) => `${Math.round(n * 10) / 10} h`;
const paidHours = (s: { start: Date; end: Date; breakMins?: number }) => Math.max(0, (s.end.getTime() - s.start.getTime()) / H - (s.breakMins ?? 0) / 60);

/** Monday 00:00 local of the week containing d, as a yyyy-MM-dd key. */
function weekKey(d: Date, tz: string) {
  const z = toZonedTime(d, tz);
  const back = (z.getDay() + 6) % 7;
  const m = new Date(z.getFullYear(), z.getMonth(), z.getDate() - back);
  return `${m.getFullYear()}-${pad(m.getMonth() + 1)}-${pad(m.getDate())}`;
}

export function checkShift(
  shift: PlacedShift,
  emp: EmployeeContext | null,
  site: { name: string; requiredLicences: string[] },
  rules: CheckRules,
): Conflict[] {
  const out: Conflict[] = [];
  const add = (code: ConflictCode, severity: Severity, message: string) => out.push({ code, severity, message });
  if (shift.end <= shift.start) add("INVALID_TIMES", "block", "The finish time must be after the start time.");
  const len = (shift.end.getTime() - shift.start.getTime()) / H;
  if (len > 14) add("LONG_SHIFT", "warn", `${fmtH(len)} shift. The award limits ordinary hours to 10 (12 by agreement).`);
  if (!shift.guardId || !emp) return out; // open shift: only the shape is checked

  if (!emp.active) add("INACTIVE", "block", `${emp.name} is inactive.`);

  // Double-booked
  const others = emp.shifts.filter((o) => o.id !== shift.id);
  for (const o of others) {
    if (o.start < shift.end && o.end > shift.start) {
      add("OVERLAP", "block", `${emp.name} is already rostered ${fmtTime(o.start, rules.tz)}–${fmtTime(o.end, rules.tz)} at ${o.siteName}.`);
    }
  }

  // Rest between shifts
  if (rules.minBreakHours > 0) {
    const before = others.filter((o) => o.end <= shift.start).sort((a, b) => b.end.getTime() - a.end.getTime())[0];
    const after = others.filter((o) => o.start >= shift.end).sort((a, b) => a.start.getTime() - b.start.getTime())[0];
    const gapBefore = before ? (shift.start.getTime() - before.end.getTime()) / H : null;
    const gapAfter = after ? (after.start.getTime() - shift.end.getTime()) / H : null;
    // Under an hour apart counts as one stretch of work, as in the pay engine.
    if (gapBefore !== null && gapBefore >= 1 && gapBefore < rules.minBreakHours) add("REST_GAP", "warn", `Only ${fmtH(gapBefore)} off before this shift (minimum ${rules.minBreakHours} h). It will be paid at the short-break rate.`);
    if (gapAfter !== null && gapAfter >= 1 && gapAfter < rules.minBreakHours) add("REST_GAP", "warn", `Only ${fmtH(gapAfter)} off before their next shift (minimum ${rules.minBreakHours} h).`);
  }

  // Weekly hours
  const wk = weekKey(shift.start, rules.tz);
  const weekHours = others.filter((o) => weekKey(o.start, rules.tz) === wk).reduce((n, o) => n + paidHours(o), 0) + paidHours(shift);
  if (weekHours > rules.weeklyOtHours) add("WEEKLY_OVERTIME", "warn", `${fmtH(weekHours)} this week, ${fmtH(weekHours - rules.weeklyOtHours)} of it overtime.`);
  if (emp.maxWeeklyHours && weekHours > emp.maxWeeklyHours) add("MAX_HOURS", "warn", `${fmtH(weekHours)} this week, over ${emp.name}'s limit of ${emp.maxWeeklyHours} h.`);

  // Leave
  const days = new Set([localDate(shift.start, rules.tz), localDate(new Date(shift.end.getTime() - 1), rules.tz)]);
  for (const l of emp.leave) {
    const hit = Array.from(days).some((d) => d >= l.startDate && d <= l.endDate);
    if (!hit) continue;
    if (l.status === "APPROVED") add("LEAVE", "block", `${emp.name} is on approved ${l.type.toLowerCase().replace("_", " ")} leave.`);
    else if (l.status === "PENDING") add("LEAVE_PENDING", "warn", `${emp.name} has asked for leave on this day.`);
  }

  // Availability (local times). Unavailable entries win; if the day has
  // "available" windows, the shift should sit inside one of them.
  const startDay = localDate(shift.start, rules.tz);
  const dow = toZonedTime(shift.start, rules.tz).getDay();
  const sMin = localMins(shift.start, rules.tz);
  const eMin = sMin + Math.round(len * 60);
  const forDay = emp.availability.filter((a) => (a.date ? a.date === startDay : a.dayOfWeek === dow));
  const overlapsWindow = (a: (typeof forDay)[number]) => {
    if (!a.startTime || !a.endTime) return true;
    let ws = hm(a.startTime), we = hm(a.endTime);
    if (we <= ws) we += 1440;
    return ws < eMin && we > sMin;
  };
  const insideWindow = (a: (typeof forDay)[number]) => {
    if (!a.startTime || !a.endTime) return true;
    let ws = hm(a.startTime), we = hm(a.endTime);
    if (we <= ws) we += 1440;
    return sMin >= ws && eMin <= we;
  };
  const unavailable = forDay.filter((a) => a.kind === "UNAVAILABLE" && overlapsWindow(a));
  if (unavailable.length) add("UNAVAILABLE", "warn", `${emp.name} has said they're unavailable${unavailable[0].startTime ? ` ${unavailable[0].startTime}–${unavailable[0].endTime}` : " that day"}.`);
  const windows = forDay.filter((a) => a.kind === "AVAILABLE");
  if (!unavailable.length && windows.length && !windows.some(insideWindow)) add("OUTSIDE_AVAILABILITY", "warn", `Outside the hours ${emp.name} is available (${windows.map((w) => (w.startTime ? `${w.startTime}–${w.endTime}` : "all day")).join(", ")}).`);

  // Licences
  const comp = guardCompliance(emp.licences, shift.start);
  for (const i of comp.issues) {
    if (i.severity === "block") add("LICENCE", rules.complianceBlock ? "block" : "warn", `${emp.name}: ${i.message}.`);
    else add("LICENCE", "warn", `${emp.name}: ${i.message}.`);
  }
  for (const req of site.requiredLicences) {
    const has = emp.licences.some((l) => l.type === req && (!l.expiryDate || new Date(l.expiryDate) >= shift.start) && l.verification !== "REJECTED");
    if (!has) add("SITE_LICENCE", "block", `${site.name} needs a ${licenceType(req).short} licence, which ${emp.name} doesn't hold.`);
  }
  return dedupe(out);
}

function fmtTime(d: Date, tz: string) { const z = toZonedTime(d, tz); return `${pad(z.getHours())}:${pad(z.getMinutes())}`; }
function dedupe(c: Conflict[]) { const seen = new Set<string>(); return c.filter((x) => (seen.has(x.message) ? false : (seen.add(x.message), true))); }

export const hasBlock = (c: Conflict[]) => c.some((x) => x.severity === "block");
