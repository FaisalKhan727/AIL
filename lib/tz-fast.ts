// Fast wall-clock parts for an instant in a time zone. The award, billing
// and conflict engines look at every half hour of every shift; going through
// Intl for each one (date-fns-tz toZonedTime, ~6 µs) dominated the cost of a
// month of shifts. A zone's UTC offset only changes at a transition, so it is
// cached per 15-minute bucket: when the offset at both ends of the bucket is
// the same, it applies to every instant inside (no zone has two transitions
// in 15 minutes); otherwise the instant is worked out on its own. Results are
// identical to toZonedTime's local getters (tests/scale.test.ts).

const BUCKET = 15 * 60_000;
const MAX_ENTRIES = 200_000;
const cache = new Map<string, Map<number, number | null>>();

const formats = new Map<string, Intl.DateTimeFormat>();

/** Offset at instant t from Intl's wall clock (date-fns-tz getTimezoneOffset is wrong for some hours after a DST change). */
function offsetAt(t: number, tz: string): number {
  let f = formats.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric" });
    formats.set(tz, f);
  }
  const p: Record<string, number> = {};
  for (const x of f.formatToParts(new Date(t))) if (x.type !== "literal") p[x.type] = Number(x.value);
  const wall = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return wall - (t - (((t % 1000) + 1000) % 1000));
}

/** The zone's offset from UTC (ms) at instant t. */
export function tzOffset(t: number, tz: string): number {
  let m = cache.get(tz);
  if (!m) { m = new Map(); cache.set(tz, m); }
  const b = Math.floor(t / BUCKET);
  let v = m.get(b);
  if (v === undefined) {
    const a = offsetAt(b * BUCKET, tz);
    const z = offsetAt((b + 1) * BUCKET - 1, tz);
    v = a === z ? a : null;
    if (m.size >= MAX_ENTRIES) m.clear();
    m.set(b, v);
  }
  return v === null ? offsetAt(t, tz) : v;
}

export interface WallParts { year: number; month: number; day: number; dow: number; hours: number; minutes: number; date: string }

const pad = (n: number) => String(n).padStart(2, "0");

const partsCache = new Map<string, Map<number, WallParts>>();

/**
 * Wall-clock date and time at instant t in tz (month 1-12, dow 0 = Sunday).
 * Results are shared (shift times repeat across thousands of shifts): treat
 * them as read-only.
 */
export function wallParts(t: number | Date, tz: string): Readonly<WallParts> {
  const ms = typeof t === "number" ? t : t.getTime();
  let m = partsCache.get(tz);
  if (!m) { m = new Map(); partsCache.set(tz, m); }
  let p = m.get(ms);
  if (!p) {
    const w = new Date(ms + tzOffset(ms, tz));
    const year = w.getUTCFullYear(), month = w.getUTCMonth() + 1, day = w.getUTCDate();
    p = Object.freeze({ year, month, day, dow: w.getUTCDay(), hours: w.getUTCHours(), minutes: w.getUTCMinutes(), date: `${year}-${pad(month)}-${pad(day)}` });
    if (m.size >= MAX_ENTRIES) m.clear();
    m.set(ms, p);
  }
  return p;
}

/** "yyyy-MM-dd" in tz, like formatInTimeZone(d, tz, "yyyy-MM-dd"). */
export function wallDate(t: number | Date, tz: string): string {
  return wallParts(t, tz).date;
}
