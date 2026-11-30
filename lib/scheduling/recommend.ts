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
import { startOfWeekMon } from "@/lib/date";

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

/** Everything except the conflict warnings, which can only lower the score. */
function baseScore(shift: OpenShift, p: Person, before: number, rules: CheckRules, minRate: number | null, w: Weights) {
  const after = before + paid(shift);
  const reasons: string[] = [];
  let s = 100;
  const ot = Math.max(0, after - Math.max(before, rules.weeklyOtHours));
  if (ot > 0) { s -= w.overtimeFlat + ot * w.overtimeHour; reasons.push(`${r1(ot)} h of overtime`); }
  s -= before * w.weekHour;
  reasons.push(`${r1(before)} h this week → ${r1(after)} h`);
  const here = p.siteShifts[shift.siteId] ?? 0;
  if (here > 0) { s += Math.min(here, w.siteShiftCap) * w.siteShift; reasons.push(`Worked here ${here} time${here === 1 ? "" : "s"} in 60 days`); }
  if (p.payRate != null && minRate != null) {
    s -= (p.payRate - minRate) * w.payDollar;
    if (p.payRate === minRate) reasons.push("Lowest pay rate among the options");
  }
  return { score: s, reasons, after };
}

const better = (a: Scored, b: Scored) => b.score - a.score || a.person.ctx.name.localeCompare(b.person.ctx.name) || a.person.ctx.id.localeCompare(b.person.ctx.id);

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
  const pool = people.filter((p) => p.ctx.active).map((p) => ({ ...p, ctx: { ...p.ctx, shifts: [...p.ctx.shifts] } }));
  const placed = new Map<string, number>();
  const check = (sh: OpenShift, p: Person) => checkShift({ id: sh.id, guardId: p.ctx.id, siteId: sh.siteId, start: sh.start, end: sh.end, breakMins: sh.breakMins }, p.ctx, site(sh.siteId), rules);

  // Hours per person per week, kept up to date as suggestions are made.
  const weekOf = (d: Date) => startOfWeekMon(d, rules.tz).getTime();
  const hours = new Map<string, Map<number, number>>();
  for (const p of pool) {
    const m = new Map<number, number>();
    for (const x of p.ctx.shifts) { const k = weekOf(x.start); m.set(k, (m.get(k) ?? 0) + paid(x)); }
    hours.set(p.ctx.id, m);
  }

  // Most constrained first. Counting fully eligible people for every shift
  // is expensive, so use what usually decides it: holding the location's
  // required licences and not being on leave or unavailable that day.
  const day = (d: Date) => new Date(d.getTime() + 0).toLocaleDateString("en-CA", { timeZone: rules.tz });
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
    const candidates = pool.filter((p) => !(opts.maxShiftsPerPerson && (placed.get(p.ctx.id) ?? 0) >= opts.maxShiftsPerPerson));
    const rates = candidates.map((p) => p.payRate).filter((r): r is number => r != null);
    const minRate = rates.length ? Math.min(...rates) : null;
    // Branch and bound: try people in order of their best possible score and
    // stop once no one left could beat the ones already found. The result is
    // the same as checking everyone.
    const pre = candidates.map((p) => ({ p, before: hours.get(p.ctx.id)!.get(wk) ?? 0 })).map((x) => ({ ...x, b: baseScore(sh, x.p, x.before, rules, minRate, w) }));
    pre.sort((a, b) => b.b.score - a.b.score || a.p.ctx.name.localeCompare(b.p.ctx.name) || a.p.ctx.id.localeCompare(b.p.ctx.id));
    const options: Scored[] = [];
    const blocks = new Map<string, number>();
    for (const x of pre) {
      if (options.length >= keep && x.b.score < options[keep - 1].score) break;
      const c = check(sh, x.p);
      const b = c.find(excludes);
      if (b) { blocks.set(b.code, (blocks.get(b.code) ?? 0) + 1); continue; }
      const warnings = c.filter((y) => y.severity === "warn");
      const reasons = warnings.length ? x.b.reasons : [...x.b.reasons, "No warnings"];
      options.push({ person: x.p, score: Math.round((x.b.score - warnings.length * w.warning) * 10) / 10, reasons, warnings, before: r1(x.before), after: r1(x.b.after) });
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
