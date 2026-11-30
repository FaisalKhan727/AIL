// Profitability and budgets: the pure half. No database, no network, so the
// API, the Reports page and the unit tests share one set of rules.
//
// A shift's figures come from the same engines as payroll and invoicing:
// labour cost is the award engine's pay lines (lib/payroll.ts) plus super on
// the superable lines only, and revenue is the location's bill rates
// including penalty bill rates (lib/billing.ts). lib/server/profitability.ts
// loads the records and calls these helpers.

import { formatInTimeZone } from "date-fns-tz";
import { weekKey, type PayLine } from "@/lib/payroll";

const r2 = (n: number) => Math.round(n * 100) / 100;

/** Pay categories that are overtime. */
export const isOvertime = (category: string) => category.startsWith("OT_");
/** Penalty categories other than overtime: paid above the ordinary rate for when the hours fall. */
export const PENALTY_CATEGORIES = new Set(["NIGHT", "PERMANENT_NIGHT", "SATURDAY", "SUNDAY", "PUBLIC_HOLIDAY", "SHORT_BREAK"]);

export interface ShiftCost {
  /** Paid hours (excludes allowance units and minimum-engagement top-ups). */
  hours: number;
  /** Gross pay: every pay line, allowances included. */
  wages: number;
  allowances: number;
  /** Super guarantee on the superable lines only (ordinary time earnings). */
  super: number;
  cost: number;
  otHours: number;
  otCost: number;
  penaltyCost: number;
}

const emptyCost = (): ShiftCost => ({ hours: 0, wages: 0, allowances: 0, super: 0, cost: 0, otHours: 0, otCost: 0, penaltyCost: 0 });

/**
 * Labour cost per shift from one calculatePay result. Super is the rate × the
 * superable lines (ordinary, penalties, superable allowances), never overtime
 * or reimbursements, rounded per shift.
 */
export function costByShift(lines: Pick<PayLine, "shiftId" | "category" | "minutes" | "amount" | "superable">[], superRate: number): Map<string, ShiftCost> {
  const out = new Map<string, ShiftCost & { ote: number }>();
  for (const l of lines) {
    const c = out.get(l.shiftId) ?? { ...emptyCost(), ote: 0 };
    c.wages += l.amount;
    if (l.superable) c.ote += l.amount;
    if (l.category === "ALLOWANCE") c.allowances += l.amount;
    else if (l.category !== "MIN_ENGAGEMENT") c.hours += l.minutes / 60;
    if (isOvertime(l.category)) { c.otHours += l.minutes / 60; c.otCost += l.amount; }
    if (PENALTY_CATEGORIES.has(l.category)) c.penaltyCost += l.amount;
    out.set(l.shiftId, c);
  }
  const res = new Map<string, ShiftCost>();
  for (const [id, c] of Array.from(out)) {
    const sup = r2((c.ote * superRate) / 100);
    const wages = r2(c.wages);
    res.set(id, {
      hours: Math.round(c.hours * 10000) / 10000, wages, allowances: r2(c.allowances), super: sup, cost: r2(wages + sup),
      otHours: Math.round(c.otHours * 10000) / 10000, otCost: r2(c.otCost), penaltyCost: r2(c.penaltyCost),
    });
  }
  return res;
}

/** Margin in dollars and as a share of revenue (null when nothing was billable). */
export function margin(revenue: number, cost: number): { margin: number; marginPct: number | null } {
  const m = r2(revenue - cost);
  return { margin: m, marginPct: revenue > 0 ? Math.round((m / revenue) * 1000) / 10 : null };
}

// ---------------------------------------------------------------------------
// Per-shift rows and aggregation
// ---------------------------------------------------------------------------

/** "actual": an approved timesheet (worked times). "estimated": anything else, at rostered times. */
export type Basis = "actual" | "estimated";

export interface ShiftRow extends ShiftCost {
  shiftId: string;
  /** Local yyyy-MM-dd of the start, in the company's time zone. */
  date: string;
  basis: Basis;
  clientId: string | null;
  clientName: string;
  siteId: string;
  siteName: string;
  guardId: string;
  guardName: string;
  /** False when the employee has no pay rate, so labour cost is unknown (0). */
  costed: boolean;
  /** Billable hours and revenue at the site's bill rates; null when the site has no bill rate. */
  billedHours: number | null;
  revenue: number | null;
  approved: boolean;
  invoiced: boolean;
  /** The shift started before "now": counts towards actual to date. */
  started: boolean;
}

export interface Totals {
  shifts: number;
  hours: number;
  actualHours: number;
  estimatedHours: number;
  wages: number;
  super: number;
  allowances: number;
  cost: number;
  revenue: number;
  /** Hours at locations with a bill rate. */
  billedHours: number;
  /** Hours at locations with no bill rate (no revenue counted). */
  unratedHours: number;
  margin: number;
  marginPct: number | null;
  otHours: number;
  otCost: number;
  penaltyCost: number;
  /** Penalty wages (nights, weekends, public holidays) as % of wages. */
  penaltyShare: number | null;
  /** Approved hours not yet on an invoice. */
  unbilledApprovedHours: number;
  /** Shifts whose employee has no pay rate (cost left out). */
  uncostedShifts: number;
}

export function emptyTotals(): Totals {
  return {
    shifts: 0, hours: 0, actualHours: 0, estimatedHours: 0, wages: 0, super: 0, allowances: 0, cost: 0, revenue: 0, billedHours: 0, unratedHours: 0,
    margin: 0, marginPct: null, otHours: 0, otCost: 0, penaltyCost: 0, penaltyShare: null, unbilledApprovedHours: 0, uncostedShifts: 0,
  };
}

/** Sum rows into totals (rounded once, at the end). */
export function totalsOf(rows: ShiftRow[]): Totals {
  const t = emptyTotals();
  for (const r of rows) {
    t.shifts++;
    t.hours += r.hours;
    if (r.basis === "actual") t.actualHours += r.hours; else t.estimatedHours += r.hours;
    t.wages += r.wages; t.super += r.super; t.allowances += r.allowances; t.cost += r.cost;
    t.otHours += r.otHours; t.otCost += r.otCost; t.penaltyCost += r.penaltyCost;
    if (r.revenue === null) t.unratedHours += r.hours;
    else { t.revenue += r.revenue; t.billedHours += r.billedHours ?? 0; }
    if (r.approved && !r.invoiced) t.unbilledApprovedHours += r.hours;
    if (!r.costed) t.uncostedShifts++;
  }
  const h = (n: number) => Math.round(n * 100) / 100;
  for (const k of ["hours", "actualHours", "estimatedHours", "billedHours", "unratedHours", "otHours", "unbilledApprovedHours"] as const) t[k] = h(t[k]);
  for (const k of ["wages", "super", "allowances", "cost", "revenue", "otCost", "penaltyCost"] as const) t[k] = r2(t[k]);
  Object.assign(t, margin(t.revenue, t.cost));
  t.penaltyShare = t.wages > 0 ? Math.round((t.penaltyCost / t.wages) * 1000) / 10 : null;
  return t;
}

/** Group rows by a key, keeping the first row's label. */
export function groupRows<K extends string>(rows: ShiftRow[], key: (r: ShiftRow) => K, label: (r: ShiftRow) => string) {
  const m = new Map<K, { key: K; label: string; rows: ShiftRow[] }>();
  for (const r of rows) {
    const k = key(r);
    const g = m.get(k) ?? { key: k, label: label(r), rows: [] };
    g.rows.push(r);
    m.set(k, g);
  }
  return Array.from(m.values());
}

// ---------------------------------------------------------------------------
// Dates: buckets and ranges, all in local calendar dates (yyyy-MM-dd)
// ---------------------------------------------------------------------------

/** Local calendar date of an instant in a time zone (DST-safe). */
export const localDate = (d: Date, tz: string) => formatInTimeZone(d, tz, "yyyy-MM-dd");

export type Period = "WEEK" | "MONTH";

/** The week (Monday) or month (first day) a local date falls in. */
export function bucketOf(date: string, period: Period): string {
  return period === "WEEK" ? weekKey(date) : `${date.slice(0, 7)}-01`;
}

const D = (s: string) => new Date(`${s}T12:00:00Z`);
const ymd = (d: Date) => d.toISOString().slice(0, 10);
export function addDays(date: string, n: number): string {
  const d = D(date);
  d.setUTCDate(d.getUTCDate() + n);
  return ymd(d);
}
export function lastOfMonth(date: string): string {
  const d = D(`${date.slice(0, 7)}-01`);
  d.setUTCMonth(d.getUTCMonth() + 1, 0);
  return ymd(d);
}
export function daysBetween(a: string, b: string): number {
  return Math.round((D(b).getTime() - D(a).getTime()) / 86_400_000);
}

/** First and last local date of the week or month starting at `start`. */
export function periodRange(period: Period, start: string): { start: string; end: string } {
  const s = bucketOf(start, period);
  return { start: s, end: period === "WEEK" ? addDays(s, 6) : lastOfMonth(s) };
}

/** The period before (by = -1) or after (by = 1). */
export function shiftPeriodStart(period: Period, start: string, by: number): string {
  const s = bucketOf(start, period);
  if (period === "WEEK") return addDays(s, 7 * by);
  const d = D(s);
  d.setUTCMonth(d.getUTCMonth() + by, 1);
  return ymd(d);
}

/** Every bucket from start to end, in order, so a trend shows empty weeks too. */
export function bucketsBetween(start: string, end: string, period: Period): string[] {
  const out: string[] = [];
  for (let b = bucketOf(start, period); b <= end && out.length < 600; b = shiftPeriodStart(period, b, 1)) out.push(b);
  return out;
}

export const PRESETS = ["this_week", "last_week", "this_month", "last_month"] as const;
export type Preset = (typeof PRESETS)[number];
export const PRESET_LABEL: Record<Preset, string> = { this_week: "This week", last_week: "Last week", this_month: "This month", last_month: "Last month" };

/** Date range for a preset, given today's local date. */
export function presetRange(p: Preset, today: string): { start: string; end: string } {
  switch (p) {
    case "this_week": return periodRange("WEEK", today);
    case "last_week": return periodRange("WEEK", shiftPeriodStart("WEEK", today, -1));
    case "this_month": return periodRange("MONTH", today);
    case "last_month": return periodRange("MONTH", shiftPeriodStart("MONTH", today, -1));
  }
}

// ---------------------------------------------------------------------------
// Budgets
// ---------------------------------------------------------------------------

export type BudgetStatus = "on_track" | "at_risk" | "over";
export const BUDGET_STATUS_LABEL: Record<BudgetStatus, string> = { on_track: "On track", at_risk: "At risk", over: "Over" };
/** At or above this share of the budget a period is "at risk". */
export const AT_RISK_SHARE = 0.9;

/**
 * Status of a spend against its budget (labour cost or hours, where more is
 * worse): over when above 100%, at risk above 90%, on track otherwise. Null
 * when there is no budget to compare with.
 */
export function budgetStatus(value: number, budget: number | null | undefined): BudgetStatus | null {
  if (budget === null || budget === undefined || !(budget > 0)) return null;
  const share = value / budget;
  if (share > 1 + 1e-9) return "over";
  if (share > AT_RISK_SHARE) return "at_risk";
  return "on_track";
}

/** value − budget, and as % of the budget. */
export function variance(value: number, budget: number | null | undefined): { amount: number; pct: number | null } | null {
  if (budget === null || budget === undefined) return null;
  return { amount: r2(value - budget), pct: budget ? Math.round(((value - budget) / budget) * 1000) / 10 : null };
}

export interface BudgetFigures { hours: number | null; labourCost: number | null; revenue: number | null; marginPct: number | null }

/**
 * A budget against what happened so far (shifts started before now) and the
 * forecast for the whole period (those plus what's rostered for the rest of
 * it). Status follows labour cost when budgeted, else hours, and uses the
 * forecast, so a month heading over shows before it gets there.
 */
export function compareBudget(budget: BudgetFigures | null, toDate: Totals, forecast: Totals) {
  const b = budget ?? { hours: null, labourCost: null, revenue: null, marginPct: null };
  const status = b.labourCost !== null ? budgetStatus(forecast.cost, b.labourCost) : budgetStatus(forecast.hours, b.hours);
  return {
    budget: b,
    actual: { hours: toDate.hours, labourCost: toDate.cost, revenue: toDate.revenue, marginPct: toDate.marginPct },
    forecast: { hours: forecast.hours, labourCost: forecast.cost, revenue: forecast.revenue, marginPct: forecast.marginPct },
    variance: {
      hours: variance(forecast.hours, b.hours),
      labourCost: variance(forecast.cost, b.labourCost),
      revenue: variance(forecast.revenue, b.revenue),
      marginPts: b.marginPct === null || forecast.marginPct === null ? null : Math.round((forecast.marginPct - b.marginPct) * 10) / 10,
    },
    status,
  };
}
