// Pay calculation. Pure: no database, no network.
//
// A shift is split at local midnight and at the night-band boundaries, each
// piece is classified (public holiday > Sunday > Saturday > night >
// ordinary), the unpaid break is taken out pro rata, and anything past the
// daily or weekly overtime threshold is moved to overtime from the end of
// the shift backwards. Every rate is a multiple of the guard's base hourly
// rate; casual multipliers include the casual loading.
//
// Defaults match the Fair Work Ombudsman pay guide for the Security Services
// Industry Award (MA000016), as percentages of the base hourly rate:
//   full-time/part-time: night span Mon–Fri 121.7%, permanent night work
//   130%, Saturday 150%, Sunday 200%, public holiday 250%;
//   casual: ordinary 125%, night 146.7%, permanent night 155%, Saturday 175%,
//   Sunday 225%, public holiday 275%;
//   overtime for everyone, casuals included (no casual loading on overtime):
//   Mon–Sat 150% for two hours then 200%, Sunday 200%, public holiday 250%.
//   less than 8 hours off between shifts: 200% (casual 225%) for the shift
//   that starts too soon, unless waived on the timesheet.
// Allowances (first aid, firearm, meal, vehicle, supervision…) are company
// settings with the pay guide amounts as defaults. A guard or site can carry
// standing allowances (paid automatically per shift, hour or week) and a
// timesheet can claim any allowance with a quantity. Every number is a
// company setting; check them against the current pay guide each 1 July.

import { wallParts } from "@/lib/tz-fast";

export const CATEGORIES = [
  "ORDINARY",
  "NIGHT",
  "PERMANENT_NIGHT",
  "SATURDAY",
  "SUNDAY",
  "PUBLIC_HOLIDAY",
  "OT_150",
  "OT_200",
  "OT_SUNDAY",
  "OT_PUBLIC_HOLIDAY",
  "SHORT_BREAK",
  "MIN_ENGAGEMENT",
  "ALLOWANCE",
  "ADJUSTMENT",
] as const;
export type Category = (typeof CATEGORIES)[number];

export const CATEGORY_LABEL: Record<Category, string> = {
  ORDINARY: "Ordinary hours",
  NIGHT: "Night shift",
  PERMANENT_NIGHT: "Permanent night work",
  SATURDAY: "Saturday",
  SUNDAY: "Sunday",
  PUBLIC_HOLIDAY: "Public holiday",
  OT_150: "Overtime (first 2 hours)",
  OT_200: "Overtime (after 2 hours)",
  OT_SUNDAY: "Overtime (Sunday)",
  OT_PUBLIC_HOLIDAY: "Overtime (public holiday)",
  SHORT_BREAK: "Less than 8 hours between shifts",
  MIN_ENGAGEMENT: "Minimum engagement top-up",
  ALLOWANCE: "Allowance",
  ADJUSTMENT: "Adjustment",
};

/** Categories paid by the hour at a multiple of the base rate. */
export type RateCategory = Exclude<Category, "ADJUSTMENT" | "ALLOWANCE" | "MIN_ENGAGEMENT">;
export type RateTable = Record<RateCategory, number>;
export const RATE_CATEGORIES = CATEGORIES.filter((c) => c !== "ADJUSTMENT" && c !== "ALLOWANCE" && c !== "MIN_ENGAGEMENT") as RateCategory[];

export const ALLOWANCE_UNITS = ["HOUR", "SHIFT", "WEEK", "KM", "EACH"] as const;
export type AllowanceUnit = (typeof ALLOWANCE_UNITS)[number];
export const UNIT_LABEL: Record<AllowanceUnit, string> = { HOUR: "per hour", SHIFT: "per shift", WEEK: "per week", KM: "per km", EACH: "each" };

export interface AllowanceRule {
  /** Stable key, e.g. FIRST_AID. Stored on guards, sites and timesheets. */
  code: string;
  name: string;
  /** Dollars per unit. */
  amount: number;
  unit: AllowanceUnit;
  /** Most that can be paid in one Monday–Sunday week, or null for no cap. */
  weeklyCap: number | null;
  /** Counts toward ordinary time earnings for super. Reimbursements
   *  (meals, vehicle km) don't. */
  superable: boolean;
}

/** Pay guide amounts (MA000016, effective 1 July 2024). */
export const DEFAULT_ALLOWANCES: AllowanceRule[] = [
  { code: "FIRST_AID", name: "First aid allowance", amount: 7.09, unit: "SHIFT", weeklyCap: 35.22, superable: true },
  { code: "FIREARM", name: "Firearm allowance", amount: 3.54, unit: "SHIFT", weeklyCap: 17.72, superable: true },
  { code: "AVIATION", name: "Aviation allowance", amount: 1.95, unit: "HOUR", weeklyCap: null, superable: true },
  { code: "BROKEN_SHIFT", name: "Broken shift allowance", amount: 16.88, unit: "EACH", weeklyCap: null, superable: true },
  { code: "MEAL", name: "Meal allowance", amount: 20.73, unit: "EACH", weeklyCap: null, superable: false },
  { code: "RELIEVING", name: "Relieving officer allowance", amount: 43.56, unit: "WEEK", weeklyCap: null, superable: true },
  { code: "SUPERVISION_1_5", name: "Supervision allowance (1–5 employees)", amount: 43.98, unit: "WEEK", weeklyCap: null, superable: true },
  { code: "SUPERVISION_6_10", name: "Supervision allowance (6–10 employees)", amount: 50.75, unit: "WEEK", weeklyCap: null, superable: true },
  { code: "SUPERVISION_11_20", name: "Supervision allowance (11–20 employees)", amount: 65.86, unit: "WEEK", weeklyCap: null, superable: true },
  { code: "SUPERVISION_21", name: "Supervision allowance (over 20 employees)", amount: 77.74, unit: "WEEK", weeklyCap: null, superable: true },
  { code: "VEHICLE_CAR", name: "Vehicle allowance (motor vehicle)", amount: 0.98, unit: "KM", weeklyCap: null, superable: false },
  { code: "VEHICLE_MOTORCYCLE", name: "Vehicle allowance (motorcycle)", amount: 0.33, unit: "KM", weeklyCap: null, superable: false },
];

/** Standing allowances are paid automatically, so they need a unit Vigilo can count. */
export const standingUnit = (u: AllowanceUnit) => u === "HOUR" || u === "SHIFT" || u === "WEEK";

export interface PayRules {
  /** Superannuation guarantee, % of ordinary time earnings (qualifying
   *  earnings from 1 July 2026, which still exclude award overtime). */
  superRate: number;
  /** Local "HH:mm". Weekday hours inside this band are paid as NIGHT. */
  nightStart: string;
  nightEnd: string;
  /** Paid hours in one shift after which the rest is overtime. */
  dailyOtHours: number;
  /** Ordinary hours per Monday–Sunday week after which the rest is overtime. */
  weeklyOtHours: number;
  /** Whether the weekly threshold applies to casual guards. */
  weeklyOtCasual: boolean;
  /** Hours off needed between shifts; a shift starting sooner is paid at
   *  the SHORT_BREAK rate. 0 turns the penalty off. */
  minBreakHours: number;
  /** Minimum paid hours per engagement. A shorter shift is topped up to this
   *  at the ordinary rate. 0 turns it off. Check the award: the Security
   *  Services award sets a minimum for casuals. */
  minEngagementCasual: number;
  minEngagementPartTime: number;
  permanent: RateTable;
  casual: RateTable;
  allowances: AllowanceRule[];
}

export const DEFAULT_RULES: PayRules = {
  superRate: 12,
  nightStart: "18:00",
  nightEnd: "06:00",
  // Award cl. 13.3(c): at most 10 ordinary hours a shift (12 by agreement).
  dailyOtHours: 10,
  weeklyOtHours: 38,
  weeklyOtCasual: true,
  // Award cl. 22: 8 hours off between shifts, else 200% until released.
  minBreakHours: 8,
  minEngagementCasual: 4,
  minEngagementPartTime: 0,
  permanent: {
    ORDINARY: 1,
    NIGHT: 1.217,
    PERMANENT_NIGHT: 1.3,
    SATURDAY: 1.5,
    SUNDAY: 2,
    PUBLIC_HOLIDAY: 2.5,
    OT_150: 1.5,
    OT_200: 2,
    OT_SUNDAY: 2,
    OT_PUBLIC_HOLIDAY: 2.5,
    SHORT_BREAK: 2,
  },
  casual: {
    ORDINARY: 1.25,
    NIGHT: 1.467,
    PERMANENT_NIGHT: 1.55,
    SATURDAY: 1.75,
    SUNDAY: 2.25,
    PUBLIC_HOLIDAY: 2.75,
    // No casual loading on overtime (pay guide, casual table 2).
    OT_150: 1.5,
    OT_200: 2,
    OT_SUNDAY: 2,
    OT_PUBLIC_HOLIDAY: 2.5,
    SHORT_BREAK: 2.25,
  },
  allowances: DEFAULT_ALLOWANCES,
};

/** Gaps shorter than this between two shifts are treated as one stretch of work, not a break. */
export const CONTINUOUS_GAP_MINS = 60;

/** Merge stored settings over the defaults, dropping anything malformed. */
export function normaliseRules(raw: unknown): PayRules {
  const r = (raw && typeof raw === "object" ? raw : {}) as Partial<PayRules>;
  const num = (v: unknown, d: number, min = 0, max = 100) =>
    typeof v === "number" && Number.isFinite(v) && v >= min && v <= max ? v : d;
  const time = (v: unknown, d: string) => (typeof v === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(v) ? v : d);
  const table = (t: unknown, d: RateTable): RateTable => {
    const o = (t && typeof t === "object" ? t : {}) as Partial<RateTable>;
    const out = { ...d };
    for (const k of Object.keys(d) as (keyof RateTable)[]) out[k] = num(o[k], d[k], 0, 10);
    return out;
  };
  return {
    superRate: num(r.superRate, DEFAULT_RULES.superRate, 0, 30),
    nightStart: time(r.nightStart, DEFAULT_RULES.nightStart),
    nightEnd: time(r.nightEnd, DEFAULT_RULES.nightEnd),
    dailyOtHours: num(r.dailyOtHours, DEFAULT_RULES.dailyOtHours, 1, 24),
    weeklyOtHours: num(r.weeklyOtHours, DEFAULT_RULES.weeklyOtHours, 1, 168),
    weeklyOtCasual: typeof r.weeklyOtCasual === "boolean" ? r.weeklyOtCasual : DEFAULT_RULES.weeklyOtCasual,
    minBreakHours: num(r.minBreakHours, DEFAULT_RULES.minBreakHours, 0, 24),
    minEngagementCasual: num(r.minEngagementCasual, DEFAULT_RULES.minEngagementCasual, 0, 12),
    minEngagementPartTime: num(r.minEngagementPartTime, DEFAULT_RULES.minEngagementPartTime, 0, 12),
    permanent: table(r.permanent, DEFAULT_RULES.permanent),
    casual: table(r.casual, DEFAULT_RULES.casual),
    allowances: Array.isArray(r.allowances) ? normaliseAllowances(r.allowances) : DEFAULT_ALLOWANCES,
  };
}

function normaliseAllowances(list: unknown[]): AllowanceRule[] {
  const seen = new Set<string>();
  const out: AllowanceRule[] = [];
  for (const raw of list.slice(0, 50)) {
    const a = (raw && typeof raw === "object" ? raw : {}) as Partial<AllowanceRule>;
    const code = typeof a.code === "string" ? a.code.trim().toUpperCase().replace(/[^A-Z0-9_]/g, "_").slice(0, 40) : "";
    const name = typeof a.name === "string" ? a.name.trim().slice(0, 80) : "";
    if (!code || !name || seen.has(code)) continue;
    if (typeof a.amount !== "number" || !Number.isFinite(a.amount) || a.amount < 0 || a.amount > 10_000) continue;
    if (!ALLOWANCE_UNITS.includes(a.unit as AllowanceUnit)) continue;
    const cap = typeof a.weeklyCap === "number" && Number.isFinite(a.weeklyCap) && a.weeklyCap > 0 ? a.weeklyCap : null;
    seen.add(code);
    out.push({ code, name, amount: a.amount, unit: a.unit as AllowanceUnit, weeklyCap: cap, superable: a.superable !== false });
  }
  return out;
}

export const SUPERABLE: Record<Category, boolean> = {
  ORDINARY: true,
  NIGHT: true,
  PERMANENT_NIGHT: true,
  SATURDAY: true,
  SUNDAY: true,
  PUBLIC_HOLIDAY: true,
  OT_150: false,
  OT_200: false,
  OT_SUNDAY: false,
  OT_PUBLIC_HOLIDAY: false,
  // Paid for ordinary hours worked, so part of ordinary time earnings.
  SHORT_BREAK: true,
  MIN_ENGAGEMENT: true, // paid as ordinary hours
  ALLOWANCE: false, // per allowance rule
  ADJUSTMENT: false,
};

export const AU_STATES = ["VIC", "NSW", "QLD", "SA", "WA", "TAS", "ACT", "NT"] as const;
export type AuState = (typeof AU_STATES)[number];

/** Best guess at a company's home state from its timezone (Canberra shares Sydney's, so ACT needs setting). */
export function stateFromTz(tz: string): AuState {
  const m: Record<string, AuState> = { "Australia/Melbourne": "VIC", "Australia/Sydney": "NSW", "Australia/Brisbane": "QLD", "Australia/Adelaide": "SA", "Australia/Perth": "WA", "Australia/Hobart": "TAS", "Australia/Darwin": "NT", "Australia/Canberra": "ACT", "Australia/ACT": "ACT" };
  return m[tz] ?? "VIC";
}

export interface TimesheetShift {
  id: string;
  start: Date; // actual (or rostered) start
  end: Date;
  breakMins: number;
  /** Allowances claimed on this timesheet. */
  claims?: AllowanceClaim[];
  /** Standing allowances of the site the shift was at. */
  siteAllowances?: string[];
  /** Admin waived the short-break penalty (e.g. a swap the guard asked for). */
  shortBreakWaived?: boolean;
  /** State of the location, so its state-only public holidays apply. */
  state?: string | null;
}

export interface AllowanceClaim { code: string; qty: number }

export interface PayLine {
  shiftId: string;
  workDate: string; // yyyy-MM-dd, local
  category: Category;
  minutes: number;
  multiplier: number;
  amount: number;
  superable: boolean;
  /** Allowance lines only. */
  allowance?: { code: string; name: string; units: number; rate: number; unit: AllowanceUnit };
}

const MIN = 60_000;
const round2 = (n: number) => Math.round(n * 100) / 100;

/**
 * The hourly rate for a penalty, rounded to the cent the way the Fair Work
 * pay guide does (half up): $26.22 × 125% = $32.775 → $32.78. Rounding to
 * 6 places first stops floating-point error (32.774999…) tipping it down.
 */
export function hourlyRate(base: number, multiplier: number): number {
  return Math.round(Math.round(base * multiplier * 1e6) / 1e4) / 100;
}
const pad = (n: number) => String(n).padStart(2, "0");

/** Paid hours on a timesheet: elapsed time less the unpaid break, never negative. */
export function paidMinutes(s: { start: Date; end: Date; breakMins: number }): number {
  const elapsed = Math.round((s.end.getTime() - s.start.getTime()) / MIN);
  return Math.max(0, elapsed - Math.max(0, s.breakMins));
}

interface Piece {
  start: number; // epoch ms
  minutes: number;
  date: string; // local yyyy-MM-dd
  base: "ORDINARY" | "NIGHT" | "PERMANENT_NIGHT" | "SATURDAY" | "SUNDAY" | "PUBLIC_HOLIDAY";
}

function hhmm(t: string): number {
  const [h, m] = t.split(":").map(Number);
  return h * 60 + m;
}

function inNight(localMinutes: number, startM: number, endM: number): boolean {
  if (startM === endM) return false;
  return startM < endM ? localMinutes >= startM && localMinutes < endM : localMinutes >= startM || localMinutes < endM;
}

/**
 * Split [start, end) into pieces on a 30-minute UTC grid (which lands on every
 * local hour and half hour in every Australian time zone), merge neighbours
 * with the same local date and class, then classify each.
 */
/**
 * Holiday keys: "yyyy-mm-dd" (everywhere), "yyyy-mm-dd@VIC" (one state), each
 * optionally followed by ">HH:mm" for a part-day holiday starting then.
 * Returns the minute of the day the holiday starts (0 = all day) or null.
 */
const holidayIndex = new WeakMap<Set<string>, Map<string, number>>();
export function holidayFrom(holidays: Set<string>, date: string, state: string | null | undefined): number | null {
  let idx = holidayIndex.get(holidays);
  if (!idx) {
    idx = new Map();
    for (const k of Array.from(holidays)) {
      const [key, from] = k.split(">");
      const m = from ? hhmm(from) : 0;
      idx.set(key, Math.min(idx.get(key) ?? m, m));
    }
    holidayIndex.set(holidays, idx);
  }
  const a = idx.get(date);
  const b = state ? idx.get(`${date}@${state}`) : undefined;
  if (a === undefined && b === undefined) return null;
  return Math.min(a ?? 1440, b ?? 1440);
}

function pieces(shift: TimesheetShift, rules: PayRules, holidays: Set<string>, tz: string): Piece[] {
  const out: Piece[] = [];
  const startMs = shift.start.getTime();
  const endMs = shift.end.getTime();
  if (endMs <= startMs) return out;
  const nightS = hhmm(rules.nightStart);
  const nightE = hhmm(rules.nightEnd);
  const GRID = 30 * MIN;
  let t = startMs;
  // The holiday lookup only changes when the date does (at most twice a shift).
  let hDate = "";
  let hFrom: number | null = null;
  while (t < endMs) {
    const next = Math.min(endMs, (Math.floor(t / GRID) + 1) * GRID);
    const local = wallParts(t, tz);
    const date = local.date;
    const dow = local.dow;
    const lm = local.hours * 60 + local.minutes;
    if (date !== hDate) { hDate = date; hFrom = holidayFrom(holidays, date, shift.state); }
    const base: Piece["base"] = hFrom !== null && lm >= hFrom
      ? "PUBLIC_HOLIDAY"
      : dow === 0
        ? "SUNDAY"
        : dow === 6
          ? "SATURDAY"
          : inNight(lm, nightS, nightE)
            ? "NIGHT"
            : "ORDINARY";
    const minutes = (next - t) / MIN;
    const prev = out[out.length - 1];
    if (prev && prev.date === date && prev.base === base) prev.minutes += minutes;
    else out.push({ start: t, minutes, date, base });
    t = next;
  }
  return out;
}

/** Take the unpaid break out of the pieces pro rata, keeping whole minutes. */
function deductBreak(ps: Piece[], breakMins: number): Piece[] {
  const total = ps.reduce((n, p) => n + p.minutes, 0);
  const brk = Math.min(Math.max(0, breakMins), total);
  if (!brk || !total) return ps;
  let remaining = brk;
  const out = ps.map((p, i) => {
    const share = i === ps.length - 1 ? remaining : Math.min(remaining, Math.round((p.minutes / total) * brk));
    remaining -= share;
    return { ...p, minutes: p.minutes - share };
  });
  return out.filter((p) => p.minutes > 0);
}

/** Monday (local) of the week a yyyy-MM-dd date falls in. */
const weekKeys = new Map<string, string>();
export function weekKey(date: string): string {
  let k = weekKeys.get(date);
  if (k === undefined) {
    const d = new Date(`${date}T12:00:00Z`);
    const back = (d.getUTCDay() + 6) % 7;
    d.setUTCDate(d.getUTCDate() - back);
    k = d.toISOString().slice(0, 10);
    if (weekKeys.size > 50_000) weekKeys.clear();
    weekKeys.set(date, k);
  }
  return k;
}

/**
 * Calculate pay lines for one guard. Shifts may arrive in any order; they are
 * processed by start time so the weekly overtime threshold is applied in the
 * order the hours were worked.
 */
export function calculatePay(
  shifts: TimesheetShift[],
  /** permanentNight: the guard is a permanent night worker (award cl. 20.3),
   *  so weekday night hours are paid at the permanent-night rate. */
  guard: { employmentType: string; baseRate: number; permanentNight?: boolean; allowances?: string[] },
  rules: PayRules,
  holidays: Set<string>,
  tz: string,
  /** priorEnd: when the guard's last shift before these ended, so the first
   *  shift here can be checked for a short break. */
  opts: { priorEnd?: Date | null } = {},
): PayLine[] {
  const table = guard.employmentType === "CASUAL" ? rules.casual : rules.permanent;
  const weekly = guard.employmentType !== "CASUAL" || rules.weeklyOtCasual;
  const weekOrdinary = new Map<string, number>();
  const lines: PayLine[] = [];
  const allowanceLines: PayLine[] = [];
  const rulesByCode = new Map(rules.allowances.map((a) => [a.code, a]));
  const weekAllowance = new Map<string, number>(); // `${week}|${code}` → $ so far
  const weeklyPaid = new Set<string>(); // `${week}|${code}` for per-week allowances
  let prevEnd = opts.priorEnd?.getTime() ?? null;

  for (const shift of [...shifts].sort((a, b) => a.start.getTime() - b.start.getTime())) {
    const ps = deductBreak(pieces(shift, rules, holidays, tz), shift.breakMins).map((p) =>
      guard.permanentNight && p.base === "NIGHT" ? { ...p, base: "PERMANENT_NIGHT" as const } : p,
    );
    const paid = ps.reduce((n, p) => n + p.minutes, 0);
    const gap = prevEnd === null ? null : shiftGapMins(prevEnd, shift.start.getTime());
    prevEnd = Math.max(prevEnd ?? 0, shift.end.getTime());
    if (!paid) continue;
    const short = !shift.shortBreakWaived && isShortBreak(gap, rules.minBreakHours);

    const wk = weekKey(ps[0].date);
    const used = weekOrdinary.get(wk) ?? 0;
    const dailyCap = rules.dailyOtHours * 60;
    const weeklyRoom = weekly ? Math.max(0, rules.weeklyOtHours * 60 - used) : Infinity;
    const ordinary = Math.min(paid, dailyCap, weeklyRoom);
    weekOrdinary.set(wk, used + ordinary);

    // Peel overtime minutes off the end of the shift.
    let ot = paid - ordinary;
    const otPieces: Piece[] = [];
    for (let i = ps.length - 1; i >= 0 && ot > 0; i--) {
      const take = Math.min(ot, ps[i].minutes);
      ps[i].minutes -= take;
      otPieces.unshift({ ...ps[i], minutes: take });
      ot -= take;
    }

    const push = (date: string, category: Category, minutes: number) => {
      if (minutes <= 0) return;
      const existing = lines.find((l) => l.shiftId === shift.id && l.workDate === date && l.category === category);
      if (existing) existing.minutes += minutes;
      else lines.push({ shiftId: shift.id, workDate: date, category, minutes, multiplier: 0, amount: 0, superable: SUPERABLE[category] });
    };

    // A shift that starts too soon after the last one is paid at the short-break
    // rate, unless what it would otherwise earn is higher (public holidays).
    for (const p of ps) push(p.date, short && table.SHORT_BREAK > table[p.base] ? "SHORT_BREAK" : p.base, p.minutes);
    // The first two hours of ordinary-day overtime in a shift are at the lower
    // rate, except after a short break, when it's all at the higher one.
    let firstTwo = short ? 0 : 120;
    for (const p of otPieces) {
      if (p.base === "PUBLIC_HOLIDAY") push(p.date, "OT_PUBLIC_HOLIDAY", p.minutes);
      else if (p.base === "SUNDAY") push(p.date, "OT_SUNDAY", p.minutes);
      else {
        const low = Math.min(firstTwo, p.minutes);
        push(p.date, "OT_150", low);
        push(p.date, "OT_200", p.minutes - low);
        firstTwo -= low;
      }
    }

    // Minimum engagement: a shift shorter than the minimum is topped up to
    // it at the ordinary rate (the top-up isn't time worked, so it doesn't
    // count towards overtime thresholds).
    const minHours = guard.employmentType === "CASUAL" ? rules.minEngagementCasual : guard.employmentType === "PART_TIME" ? rules.minEngagementPartTime : 0;
    if (minHours > 0 && paid < minHours * 60) push(ps[0].date, "MIN_ENGAGEMENT", Math.round(minHours * 60 - paid));

    // Allowances: standing ones from the guard and the site, then claims.
    const wk2 = weekKey(ps[0].date);
    const add = (rule: AllowanceRule, units: number) => {
      if (rule.unit === "WEEK") {
        const k = `${wk2}|${rule.code}`;
        if (weeklyPaid.has(k)) return;
        weeklyPaid.add(k);
        units = 1;
      }
      if (!(units > 0)) return;
      const k = `${wk2}|${rule.code}`;
      const so = weekAllowance.get(k) ?? 0;
      let amount = round2(units * rule.amount);
      if (rule.weeklyCap !== null && amount > round2(rule.weeklyCap - so)) {
        // Capped: pay what's left of the cap, as a part unit so payroll
        // systems that multiply units × rate get the same amount.
        amount = Math.max(0, round2(rule.weeklyCap - so));
        units = rule.amount ? Math.round((amount / rule.amount) * 10000) / 10000 : 0;
      }
      if (amount <= 0) return;
      weekAllowance.set(k, round2(so + amount));
      const existing = allowanceLines.find((l) => l.shiftId === shift.id && l.allowance?.code === rule.code);
      if (existing && existing.allowance) {
        existing.allowance.units = Math.round((existing.allowance.units + units) * 10000) / 10000;
        existing.amount = round2(existing.amount + amount);
        return;
      }
      allowanceLines.push({
        shiftId: shift.id, workDate: ps[0].date, category: "ALLOWANCE", minutes: 0, multiplier: 1, amount, superable: rule.superable,
        allowance: { code: rule.code, name: rule.name, units: Math.round(units * 10000) / 10000, rate: rule.amount, unit: rule.unit },
      });
    };
    const standing = new Set([...(guard.allowances ?? []), ...(shift.siteAllowances ?? [])]);
    for (const code of standing) {
      const rule = rulesByCode.get(code);
      if (!rule || !standingUnit(rule.unit)) continue;
      add(rule, rule.unit === "HOUR" ? paid / 60 : 1);
    }
    for (const c of shift.claims ?? []) {
      const rule = rulesByCode.get(c.code);
      if (!rule || standing.has(c.code) && standingUnit(rule.unit)) continue; // already paid automatically
      add(rule, c.qty);
    }
  }

  for (const l of lines) {
    l.multiplier = l.category === "MIN_ENGAGEMENT" ? table.ORDINARY : table[l.category as RateCategory];
    l.amount = round2((l.minutes / 60) * hourlyRate(guard.baseRate, l.multiplier));
  }
  return [...lines, ...allowanceLines];
}

/** Minutes between one shift's end and the next one's start. */
export function shiftGapMins(prevEndMs: number, startMs: number): number {
  return Math.round((startMs - prevEndMs) / MIN);
}

/** True when the time off before a shift is a real break but shorter than the minimum. */
export function isShortBreak(gapMins: number | null, minBreakHours: number): boolean {
  return gapMins !== null && minBreakHours > 0 && gapMins >= CONTINUOUS_GAP_MINS && gapMins < minBreakHours * 60;
}

export function payTotals(lines: { amount: number; superable: boolean; minutes?: number; hours?: number; category?: string }[], superRate: number) {
  const gross = round2(lines.reduce((n, l) => n + l.amount, 0));
  const ote = round2(lines.filter((l) => l.superable).reduce((n, l) => n + l.amount, 0));
  // Allowance "hours" are units (km, meals), not time worked.
  const hours = round2(lines.filter((l) => l.category !== "ALLOWANCE").reduce((n, l) => n + (l.hours ?? (l.minutes ?? 0) / 60), 0));
  return { gross, ote, super: round2((ote * superRate) / 100), hours };
}

// ---------------------------------------------------------------------------
// Pay periods
// ---------------------------------------------------------------------------

export type PayFrequency = "WEEKLY" | "FORTNIGHTLY";

const DAY = 86_400_000;
const toDate = (s: string) => new Date(`${s}T00:00:00.000Z`);
const ymd = (d: Date) => d.toISOString().slice(0, 10);

/**
 * The pay period containing `date` (yyyy-MM-dd). Periods start on `anchor`
 * (a yyyy-MM-dd that began some period) and repeat every 7 or 14 days.
 */
export function periodFor(date: string, frequency: PayFrequency, anchor: string): { start: string; end: string } {
  const len = frequency === "FORTNIGHTLY" ? 14 : 7;
  const offset = Math.round((toDate(date).getTime() - toDate(anchor).getTime()) / DAY);
  const k = Math.floor(offset / len);
  const start = new Date(toDate(anchor).getTime() + k * len * DAY);
  return { start: ymd(start), end: ymd(new Date(start.getTime() + (len - 1) * DAY)) };
}

export function shiftPeriod(p: { start: string; end: string }, by: number): { start: string; end: string } {
  const len = Math.round((toDate(p.end).getTime() - toDate(p.start).getTime()) / DAY) + 1;
  const s = new Date(toDate(p.start).getTime() + by * len * DAY);
  return { start: ymd(s), end: ymd(new Date(s.getTime() + (len - 1) * DAY)) };
}

// ---------------------------------------------------------------------------
// Timesheet checks
// ---------------------------------------------------------------------------

export interface TimesheetFlag {
  code: "NO_CLOCK_IN" | "NO_CLOCK_OUT" | "LATE" | "EARLY_FINISH" | "OVER_ROSTER" | "LONG_SHIFT" | "SHORT_BREAK";
  label: string;
}

/** Things an approver should look at before approving a timesheet. */
export function timesheetFlags(
  s: { startAt: Date; endAt: Date; clockInAt: Date | null; clockOutAt: Date | null; workedStart: Date | null; workedEnd: Date | null; breakMins: number },
  now: Date = new Date(),
  /** Minutes off since the guard's previous shift, if known. */
  ctx: { gapMins?: number | null; minBreakHours?: number; shortBreakWaived?: boolean } = {},
): TimesheetFlag[] {
  const flags: TimesheetFlag[] = [];
  const mins = (a: Date, b: Date) => Math.round((a.getTime() - b.getTime()) / MIN);
  const edited = Boolean(s.workedStart && !s.clockInAt);
  if (!s.clockInAt && !edited && s.startAt < now) flags.push({ code: "NO_CLOCK_IN", label: "No clock-in" });
  if (s.clockInAt && !s.clockOutAt && !s.workedEnd && s.endAt < now) flags.push({ code: "NO_CLOCK_OUT", label: "No clock-out" });
  if (s.clockInAt && mins(s.clockInAt, s.startAt) > 15) flags.push({ code: "LATE", label: `Started ${mins(s.clockInAt, s.startAt)} min late` });
  const end = s.workedEnd ?? s.clockOutAt;
  if (end && mins(s.endAt, end) > 15) flags.push({ code: "EARLY_FINISH", label: `Finished ${mins(s.endAt, end)} min early` });
  if (end && mins(end, s.endAt) > 15) flags.push({ code: "OVER_ROSTER", label: `${mins(end, s.endAt)} min past rostered end` });
  const start = s.workedStart ?? s.startAt;
  const hrs = paidMinutes({ start, end: end ?? s.endAt, breakMins: s.breakMins }) / 60;
  if (hrs > 12) flags.push({ code: "LONG_SHIFT", label: `${Math.round(hrs * 10) / 10} h shift` });
  if (!ctx.shortBreakWaived && isShortBreak(ctx.gapMins ?? null, ctx.minBreakHours ?? 0))
    flags.push({ code: "SHORT_BREAK", label: `Short break (${Math.round(((ctx.gapMins ?? 0) / 60) * 10) / 10} h off)` });
  return flags;
}
