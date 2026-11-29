// Shift patterns: the regular shifts a site runs (e.g. Crown Casino: Day
// 08:00–16:00, Evening 16:00–00:00, Night 00:00–08:00), turned into dated
// shifts for a roster. Times are local to the company's timezone, so a
// pattern keeps its wall-clock times across daylight-saving changes.

import { fromZonedTime } from "date-fns-tz";

export const DAYS = ["SUN", "MON", "TUE", "WED", "THU", "FRI", "SAT"] as const;
export type Day = (typeof DAYS)[number];

export interface PatternLike {
  id: string;
  siteId: string;
  name: string;
  startTime: string; // HH:mm
  endTime: string; // HH:mm; at or before start means it finishes the next day
  daysOfWeek: string; // "MON,TUE,…"
  headcount: number;
  role: string | null;
  active: boolean;
}

export interface Occurrence { templateId: string; siteId: string; name: string; start: Date; end: Date; headcount: number; role: string | null }

export const PRESETS: { key: string; label: string; shifts: { name: string; startTime: string; endTime: string }[] }[] = [
  { key: "3x8-8", label: "24/7 in three 8-hour shifts from 8am", shifts: [{ name: "Day", startTime: "08:00", endTime: "16:00" }, { name: "Evening", startTime: "16:00", endTime: "00:00" }, { name: "Night", startTime: "00:00", endTime: "08:00" }] },
  { key: "3x8-6", label: "24/7 in three 8-hour shifts from 6am", shifts: [{ name: "Morning", startTime: "06:00", endTime: "14:00" }, { name: "Afternoon", startTime: "14:00", endTime: "22:00" }, { name: "Night", startTime: "22:00", endTime: "06:00" }] },
  { key: "2x12", label: "24/7 in two 12-hour shifts", shifts: [{ name: "Day", startTime: "06:00", endTime: "18:00" }, { name: "Night", startTime: "18:00", endTime: "06:00" }] },
  { key: "night", label: "Overnight only, 6pm to 6am", shifts: [{ name: "Night", startTime: "18:00", endTime: "06:00" }] },
  { key: "business", label: "Business hours, 9am to 5pm", shifts: [{ name: "Day", startTime: "09:00", endTime: "17:00" }] },
];

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
export const validTime = (t: string) => TIME.test(t);
export const crossesMidnight = (start: string, end: string) => end <= start;
export function patternHours(start: string, end: string) {
  const m = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));
  let d = m(end) - m(start);
  if (d <= 0) d += 1440;
  return d / 60;
}

const pad = (n: number) => String(n).padStart(2, "0");
function addDays(ymd: string, n: number) {
  const d = new Date(`${ymd}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
const dayOf = (ymd: string) => DAYS[new Date(`${ymd}T12:00:00Z`).getUTCDay()];

/**
 * Every occurrence of the active patterns that starts on a local date from
 * `fromDate` to `toDate` (inclusive, yyyy-MM-dd). A Night 00:00–08:00 shift
 * on Monday starts at Monday 00:00 (the end of Sunday evening).
 */
export function expandPatterns(patterns: PatternLike[], fromDate: string, toDate: string, tz: string): Occurrence[] {
  const out: Occurrence[] = [];
  for (let d = fromDate; d <= toDate; d = addDays(d, 1)) {
    const dow = dayOf(d);
    for (const p of patterns) {
      if (!p.active || !p.daysOfWeek.split(",").map((x) => x.trim().toUpperCase()).includes(dow)) continue;
      const start = fromZonedTime(`${d}T${p.startTime}:00`, tz);
      const endDay = crossesMidnight(p.startTime, p.endTime) ? addDays(d, 1) : d;
      const end = fromZonedTime(`${endDay}T${p.endTime}:00`, tz);
      out.push({ templateId: p.id, siteId: p.siteId, name: p.name, start, end, headcount: Math.max(1, p.headcount), role: p.role });
    }
  }
  return out.sort((a, b) => a.start.getTime() - b.start.getTime() || a.siteId.localeCompare(b.siteId));
}

/**
 * Which occurrences still need shifts, given what's already rostered: an
 * occurrence is covered by existing shifts at the same site with the same
 * start and end (assigned or open), up to its headcount.
 */
export function missingFromRoster(occ: Occurrence[], existing: { siteId: string; start: Date; end: Date }[]) {
  const have = new Map<string, number>();
  for (const e of existing) { const k = `${e.siteId}|${e.start.getTime()}|${e.end.getTime()}`; have.set(k, (have.get(k) ?? 0) + 1); }
  const need: (Occurrence & { count: number })[] = [];
  for (const o of occ) {
    const k = `${o.siteId}|${o.start.getTime()}|${o.end.getTime()}`;
    const got = have.get(k) ?? 0;
    const used = Math.min(got, o.headcount);
    have.set(k, got - used);
    if (o.headcount - used > 0) need.push({ ...o, count: o.headcount - used });
  }
  return need;
}

export const fmtDays = (daysOfWeek: string) => {
  const set = new Set(daysOfWeek.split(",").map((d) => d.trim().toUpperCase()));
  if (set.size === 7) return "Every day";
  if (["MON", "TUE", "WED", "THU", "FRI"].every((d) => set.has(d)) && set.size === 5) return "Weekdays";
  if (set.size === 2 && set.has("SAT") && set.has("SUN")) return "Weekends";
  return DAYS.filter((d) => set.has(d)).map((d) => d[0] + d.slice(1).toLowerCase()).join(", ");
};
export const localYmd = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
