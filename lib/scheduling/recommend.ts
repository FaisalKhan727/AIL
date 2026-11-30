// Roster recommendations: who should work each open shift.
//
// Deterministic and explainable, no machine learning. Hard constraints are
// the conflict engine's blocks (double-booking, leave, unavailability, rest
// gap, personal hour limits, licences, location requirements): a person with
// a block is never suggested. Soft constraints are scored:
//   - warnings from the conflict engine (overtime, pending leave, outside
//     stated availability, long shift)
//   - overtime the shift would cause (penalty rates cost money)
//   - spreading hours fairly (people with fewer hours that week first)
//   - continuity (people who already know the location)
//   - pay rate (cheaper when everything else is equal)
// Shifts are filled most-constrained first (fewest eligible people), and each
// suggestion is added to that person's week before the next shift is checked,
// so suggestions never conflict with each other.

import { checkShift, type CheckRules, type Conflict, type EmployeeContext } from "@/lib/scheduling/conflicts";
import { wallParts } from "@/lib/tz-fast";

export interface OpenShift { id: string; siteId: string; start: Date; end: Date; breakMins: number }
export interface Person {
  ctx: EmployeeContext;
  /** Hourly base rate, if known. */
  payRate: number | null;
  /** Shifts worked at each location in the last 60 days. */
  siteShifts: Record<string, number>;
}
export interface Weights { warning: number; overtimeHour: number; overtimeFlat: number; weekHour: number; siteShift: number; siteShiftCap: number; payDollar: number }
export const DEFAULT_WEIGHTS: Weights = { warning: 15, overtimeHour: 3, overtimeFlat: 20, weekHour: 0.5, siteShift: 1.5, siteShiftCap: 10, payDollar: 0.8 };

export interface Suggestion {
  shiftId: string;
  guardId: string;
  name: string;
  score: number;
  reasons: string[];
  warnings: string[];
  weekHoursBefore: number;
  weekHoursAfter: number;
  /** Next best people, for a manager who wants someone else. */
  alternatives: { guardId: string; name: string; score: number }[];
}
export interface Unfilled { shiftId: string; reason: string }

/**
 * Warnings a manager may accept when assigning by hand, but which rule a
 * person out of a suggestion: they said they're unavailable, it takes them
 * over their own hour limit, they've asked for leave, or a licence problem.
 */
const HARD_FOR_SUGGESTIONS = new Set(["UNAVAILABLE", "MAX_HOURS", "LEAVE_PENDING", "LICENCE"]);
const excludes = (c: Conflict) => c.severity === "block" || HARD_FOR_SUGGESTIONS.has(c.code);

const H = 3_600_000;
const r1 = (n: number) => Math.round(n * 10) / 10;
const paid = (s: { start: Date; end: Date; breakMins: number }) => Math.max(0, (s.end.getTime() - s.start.getTime()) / H - s.breakMins / 60);

interface Scored { person: Person; score: number; reasons: string[]; warnings: Conflict[]; before: number; after: number }

/**
 * Everything except the conflict warnings, which can only lower the score.
 * `here` is the person's shifts at the location in 60 days and `payTerm`
 * (payRate - minRate) * payDollar, or null without a rate; the arithmetic
 * is done in this order so scores are exactly reproducible.
 */
function baseScore(shiftHours: number, here: number, payTerm: number | null, before: number, weeklyOtHours: number, w: Weights): number {
  const after = before + shiftHours;
  let s = 100;
  const ot = Math.max(0, after - Math.max(before, weeklyOtHours));
  if (ot > 0) s -= w.overtimeFlat + ot * w.overtimeHour;
  s -= before * w.weekHour;
  if (here > 0) s += Math.min(here, w.siteShiftCap) * w.siteShift;
  if (payTerm !== null) s -= payTerm;
  return s;
}

/** The reasons behind baseScore, worded for the manager (only built for people actually considered). */
function baseReasons(shift: OpenShift, p: Person, before: number, rules: CheckRules, minRate: number | null) {
  const after = before + paid(shift);
  const reasons: string[] = [];
  const ot = Math.max(0, after - Math.max(before, rules.weeklyOtHours));
  if (ot > 0) reasons.push(`${r1(ot)} h of overtime`);
  reasons.push(`${r1(before)} h this week → ${r1(after)} h`);
  const here = p.siteShifts[shift.siteId] ?? 0;
  if (here > 0) reasons.push(`Worked here ${here} time${here === 1 ? "" : "s"} in 60 days`);
  if (p.payRate != null && minRate != null && p.payRate === minRate) reasons.push("Lowest pay rate among the options");
  return reasons;
}

/**
 * Yields the indexes in `ids` best first (higher score, then lower rank)
 * without sorting them all: the search below usually stops after a handful.
 * A binary heap over plain arrays, so 10,000 people cost no allocations.
 */
function* bestFirst(ids: Int32Array, score: Float64Array, rank: Int32Array): Generator<number> {
  const h = ids.slice();
  let n = h.length;
  const above = (a: number, b: number) => score[a] > score[b] || (score[a] === score[b] && rank[a] < rank[b]);
  const down = (i: number) => {
    for (;;) {
      const l = 2 * i + 1, r = l + 1;
      let m = i;
      if (l < n && above(h[l], h[m])) m = l;
      if (r < n && above(h[r], h[m])) m = r;
      if (m === i) return;
      const t = h[i]; h[i] = h[m]; h[m] = t;
      i = m;
    }
  };
  for (let i = (n >> 1) - 1; i >= 0; i--) down(i);
  while (n > 0) {
    const top = h[0];
    n--;
    if (n > 0) { h[0] = h[n]; down(0); }
    yield top;
  }
}

/** Monday of the week (local) as a UTC-midnight key, memoised: the same shift times recur across people. */
const weekCache = new Map<string, Map<number, number>>();
function weekKeyOf(d: Date, tz: string) {
  let m = weekCache.get(tz);
  if (!m) { m = new Map(); weekCache.set(tz, m); }
  const t = d.getTime();
  let k = m.get(t);
  if (k === undefined) {
    const z = wallParts(t, tz);
    k = Date.UTC(z.year, z.month - 1, z.day - ((z.dow + 6) % 7));
    if (m.size > 200_000) m.clear();
    m.set(t, k);
  }
  return k;
}

const better = (a: Scored, b: Scored) => b.score - a.score || a.person.ctx.name.localeCompare(b.person.ctx.name) || a.person.ctx.id.localeCompare(b.person.ctx.id);
/** Same order as String#localeCompare with no arguments, without its per-call set-up. */
const collator = new Intl.Collator();

/**
 * Hours per week from a person's shifts, cached by the caller's shifts array
 * (the cover list ranks dozens of shifts against the same people). Never
 * mutated: recommend works on a copy.
 */
const weekHoursCache = new WeakMap<object, { len: number; byWeek: Map<number, number> }>();
function weekHoursOf(shifts: EmployeeContext["shifts"], tz: string): Map<number, number> {
  const hit = weekHoursCache.get(shifts);
  if (hit && hit.len === shifts.length) return hit.byWeek;
  const byWeek = new Map<number, number>();
  for (const x of shifts) { const k = weekKeyOf(x.start, tz); byWeek.set(k, (byWeek.get(k) ?? 0) + paid(x)); }
  weekHoursCache.set(shifts, { len: shifts.length, byWeek });
  return byWeek;
}

export function recommend(
  shifts: OpenShift[],
  people: Person[],
  sites: Map<string, { name: string; requiredLicences: string[] }>,
  rules: CheckRules,
  opts: { weights?: Weights; maxShiftsPerPerson?: number; alternatives?: number } = {},
): { suggestions: Suggestion[]; unfilled: Unfilled[] } {
  const w = opts.weights ?? DEFAULT_WEIGHTS;
  const keep = 1 + (opts.alternatives ?? 3);
  const site = (id: string) => sites.get(id) ?? { name: "this location", requiredLicences: [] };
  // Work on copies so the caller's contexts aren't changed.
  const active = people.filter((p) => p.ctx.active);
  const pool = active.map((p) => ({ ...p, ctx: { ...p.ctx, shifts: [...p.ctx.shifts] } }));
  const placed = new Map<string, number>();
  const check = (sh: OpenShift, p: Person) => checkShift({ id: sh.id, guardId: p.ctx.id, siteId: sh.siteId, start: sh.start, end: sh.end, breakMins: sh.breakMins }, p.ctx, site(sh.siteId), rules);

  // Hours per person per week, kept up to date as suggestions are made.
  // Keyed by the local date of the week's Monday (as startOfWeekMon, without Intl per call).
  const weekOf = (d: Date) => weekKeyOf(d, rules.tz);
  // Ties on score go by name, then id: ranked once instead of compared per sort.
  // People are addressed by their index in the pool from here on.
  const n = pool.length;
  const rank = new Int32Array(n);
  Array.from(pool.keys()).sort((a, b) => collator.compare(pool[a].ctx.name, pool[b].ctx.name) || collator.compare(pool[a].ctx.id, pool[b].ctx.id)).forEach((i, r) => { rank[i] = r; });
  const hours = new Map<string, Map<number, number>>();
  active.forEach((p) => hours.set(p.ctx.id, new Map(weekHoursOf(p.ctx.shifts, rules.tz))));
  // Everyone's hours in one week, as an array, kept in step with `hours`.
  const weekArrays = new Map<number, Float64Array>();
  const hoursIn = (wk: number) => {
    let a = weekArrays.get(wk);
    if (!a) { a = new Float64Array(n); for (let i = 0; i < n; i++) a[i] = hours.get(pool[i].ctx.id)!.get(wk) ?? 0; weekArrays.set(wk, a); }
    return a;
  };
  const indexOf = new Map(pool.map((p, i) => [p.ctx.id, i]));
  const all = Int32Array.from(pool.keys());
  const score = new Float64Array(n);
  // Who has worked where (sparse: most people at a handful of locations).
  const history = new Map<string, Map<number, number>>();
  pool.forEach((p, i) => { for (const [siteId, count] of Object.entries(p.siteShifts)) { let m = history.get(siteId); if (!m) { m = new Map(); history.set(siteId, m); } m.set(i, count); } });
  // (payRate - minRate) * payDollar per person, worked out again only when minRate changes.
  const payTerm = new Float64Array(n);
  const hasRate = Uint8Array.from(pool, (p) => (p.payRate != null ? 1 : 0));
  let payFor: number | null | undefined;

  // Most constrained first. Counting fully eligible people for every shift
  // is expensive, so use what usually decides it: holding the location's
  // required licences and not being on leave or unavailable that day.
  const day = (d: Date) => wallParts(d, rules.tz).date;
  const holds = (p: Person, req: string[]) => req.every((t) => p.ctx.licences.some((l) => l.type === t));
  const away = (p: Person, d: string, dow: number) =>
    p.ctx.leave.some((l) => l.status === "APPROVED" && d >= l.startDate && d <= l.endDate) ||
    p.ctx.availability.some((a) => a.kind === "UNAVAILABLE" && !a.startTime && (a.date ? a.date === d : a.dayOfWeek === dow));
  const roughCount = new Map(shifts.map((sh) => {
    const d = day(sh.start);
    const dow = new Date(`${d}T12:00:00Z`).getUTCDay();
    const req = site(sh.siteId).requiredLicences;
    return [sh.id, pool.filter((p) => holds(p, req) && !away(p, d, dow)).length];
  }));
  const order = [...shifts].sort((a, b) => roughCount.get(a.id)! - roughCount.get(b.id)! || a.start.getTime() - b.start.getTime() || a.id.localeCompare(b.id));

  const suggestions: Suggestion[] = [];
  const unfilled: Unfilled[] = [];
  for (const sh of order) {
    const wk = weekOf(sh.start);
    const candidates = opts.maxShiftsPerPerson ? all.filter((i) => (placed.get(pool[i].ctx.id) ?? 0) < opts.maxShiftsPerPerson!) : all;
    let minRate: number | null = null;
    for (const i of candidates) { const r = pool[i].payRate; if (r != null && (minRate === null || r < minRate)) minRate = r; }
    // Branch and bound: try people in order of their best possible score and
    // stop once no one left could beat the ones already found. The result is
    // the same as checking everyone.
    const len = paid(sh);
    const wh = hoursIn(wk);
    if (payFor !== minRate) { payFor = minRate; for (let i = 0; i < n; i++) payTerm[i] = hasRate[i] && minRate != null ? (pool[i].payRate! - minRate) * w.payDollar : 0; }
    const here = history.get(sh.siteId);
    const ot = rules.weeklyOtHours;
    for (const i of candidates) score[i] = baseScore(len, here?.get(i) ?? 0, hasRate[i] && minRate != null ? payTerm[i] : null, wh[i], ot, w);
    const options: Scored[] = [];
    const blocks = new Map<string, number>();
    for (const i of bestFirst(candidates, score, rank)) {
      if (options.length >= keep && score[i] < options[keep - 1].score) break;
      const p = pool[i];
      const before = wh[i];
      const c = check(sh, p);
      const b = c.find(excludes);
      if (b) { blocks.set(b.code, (blocks.get(b.code) ?? 0) + 1); continue; }
      const warnings = c.filter((y) => y.severity === "warn");
      const base = baseReasons(sh, p, before, rules, minRate);
      const reasons = warnings.length ? base : [...base, "No warnings"];
      options.push({ person: p, score: Math.round((score[i] - warnings.length * w.warning) * 10) / 10, reasons, warnings, before: r1(before), after: r1(before + len) });
      options.sort(better);
    }
    const best = options[0];
    if (!best) {
      const top = Array.from(blocks).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([code, n]) => `${n} ${BLOCK_LABEL[code] ?? code.toLowerCase()}`);
      unfilled.push({ shiftId: sh.id, reason: pool.length ? `No one can work it: ${top.join(", ")}.` : "No active employees." });
      continue;
    }
    suggestions.push({
      shiftId: sh.id,
      guardId: best.person.ctx.id,
      name: best.person.ctx.name,
      score: best.score,
      reasons: best.reasons,
      warnings: best.warnings.map((x) => x.message),
      weekHoursBefore: best.before,
      weekHoursAfter: best.after,
      alternatives: options.slice(1, keep).map((o) => ({ guardId: o.person.ctx.id, name: o.person.ctx.name, score: o.score })),
    });
    // The suggestion now counts as rostered for every later check.
    best.person.ctx.shifts.push({ id: sh.id, start: sh.start, end: sh.end, breakMins: sh.breakMins, siteName: site(sh.siteId).name });
    const hm = hours.get(best.person.ctx.id)!;
    hm.set(wk, (hm.get(wk) ?? 0) + paid(sh));
    weekArrays.get(wk)![indexOf.get(best.person.ctx.id)!] = hm.get(wk)!;
    placed.set(best.person.ctx.id, (placed.get(best.person.ctx.id) ?? 0) + 1);
  }
  // Present in time order.
  const at = new Map(shifts.map((s) => [s.id, s.start.getTime()]));
  suggestions.sort((a, b) => at.get(a.shiftId)! - at.get(b.shiftId)!);
  return { suggestions, unfilled };
}

const BLOCK_LABEL: Record<string, string> = {
  OVERLAP: "already working", LEAVE: "on leave", UNAVAILABLE: "unavailable", REST_GAP: "too soon after another shift",
  MAX_HOURS: "at their hour limit", LEAVE_PENDING: "asked for leave", LICENCE: "licence problem", SITE_LICENCE: "missing a licence this location needs", INACTIVE: "inactive",
};
