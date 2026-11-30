// Patrol schedules: how many tours a run does each day, in which window, on
// which days, and the checkpoint order of each tour. Pure, so the generator
// and the tests share one definition.
import { fromZonedTime } from "date-fns-tz";

export interface RunSchedule {
  toursPerDay: number;
  /** Company-local "HH:mm"; the window may cross midnight (22:00 to 06:00). Unset: the whole day. */
  windowStart: string | null;
  windowEnd: string | null;
  /** Days of the week the run is patrolled, 0 = Sunday. */
  days: number[];
}

export interface TourWindow { tour: number; start: Date; end: Date }

export const MAX_TOURS_PER_DAY = 24;
const HM_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

export function isHm(v: unknown): v is string {
  return typeof v === "string" && HM_RE.test(v);
}

/** Minutes after midnight for "HH:mm", or null. */
export function hmMinutes(v: string | null | undefined): number | null {
  const m = v ? HM_RE.exec(v) : null;
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}

/** Day of the week (0 = Sunday) of a yyyy-MM-dd date. */
export function dayOfWeek(date: string): number {
  return new Date(`${date}T12:00:00Z`).getUTCDay();
}

export function addDaysIso(date: string, n: number): string {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** The instant of a wall-clock time `mins` after midnight on `date` in `tz` (mins may run past midnight). */
function wallTime(date: string, mins: number, tz: string): Date {
  const day = addDaysIso(date, Math.floor(mins / 1440));
  const m = ((mins % 1440) + 1440) % 1440;
  const hh = String(Math.floor(m / 60)).padStart(2, "0");
  const mm = String(m % 60).padStart(2, "0");
  return fromZonedTime(`${day}T${hh}:${mm}:00`, tz);
}

/**
 * The tours due on a date: the window split evenly between them. A window
 * that crosses midnight belongs to the date it starts on. No tours on days
 * the run isn't patrolled.
 */
export function tourWindows(s: RunSchedule, date: string, tz: string): TourWindow[] {
  const n = Math.min(MAX_TOURS_PER_DAY, Math.max(0, Math.floor(s.toursPerDay)));
  if (!n || !s.days.includes(dayOfWeek(date))) return [];
  const start = hmMinutes(s.windowStart) ?? 0;
  let end = hmMinutes(s.windowEnd) ?? 1440;
  if (end <= start) end += 1440; // crosses midnight (equal: a full 24 hours)
  const len = end - start;
  const out: TourWindow[] = [];
  for (let i = 0; i < n; i++) {
    const a = start + Math.round((len * i) / n);
    const b = start + Math.round((len * (i + 1)) / n);
    out.push({ tour: i + 1, start: wallTime(date, a, tz), end: wallTime(date, b, tz) });
  }
  return out;
}

/** 32-bit FNV-1a hash of a string. */
export function hashSeed(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** A small deterministic PRNG (mulberry32). */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Fisher-Yates with a seeded PRNG: the same seed always gives the same order. */
export function seededShuffle<T>(items: readonly T[], seed: string): T[] {
  const out = [...items];
  const r = rng(hashSeed(seed));
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(r() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/**
 * A job's checkpoint order. Randomised routes shuffle per job (seeded by run,
 * date and tour, so regenerating the same job gives the same order and the
 * office can't be second-guessed by guards from yesterday's order).
 */
export function jobRouteOrder(route: readonly string[], randomise: boolean, seed: { runId: string; date: string; tour: number }): string[] {
  return randomise ? seededShuffle(route, `${seed.runId}:${seed.date}:${seed.tour}`) : [...route];
}

/** "Tonight 22:00–06:00, 3 tours, every day", for lists. */
export function scheduleLabel(s: RunSchedule): string {
  if (!s.toursPerDay) return "Scheduled by hand";
  const DAY = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  const days = s.days.length === 7 ? "every day" : s.days.length === 0 ? "no days" : [...s.days].sort().map((d) => DAY[d]).join(", ");
  const win = s.windowStart || s.windowEnd ? `${s.windowStart ?? "00:00"}–${s.windowEnd ?? "24:00"}` : "any time";
  return `${s.toursPerDay} tour${s.toursPerDay === 1 ? "" : "s"} ${win}, ${days}`;
}
