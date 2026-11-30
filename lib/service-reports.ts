// Client service reports: the pure half. lib/server/service-reports.ts loads
// the records for one client and period and hands them to these helpers, so
// the API, the print view and the unit tests agree on every figure.
import { addDays, bucketOf, lastOfMonth, localDate } from "@/lib/profitability";

export const PERIODS = ["week", "month", "custom"] as const;
export type ReportPeriod = (typeof PERIODS)[number];
export const DEFAULT_GRACE_MINS = 10;
const H = 3_600_000;
const r1 = (n: number) => Math.round(n * 10) / 10;
const r2 = (n: number) => Math.round(n * 100) / 100;
const YMD = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Local date range for a report: the Monday-Sunday week or calendar month
 * containing `date`, or `from`..`to` as given. Null when the dates are bad
 * or the range is longer than a year.
 */
export function resolvePeriod(p: { period?: string | null; date?: string | null; from?: string | null; to?: string | null }): { from: string; to: string } | null {
  if (p.period === "week" || p.period === "month") {
    if (!p.date || !YMD.test(p.date)) return null;
    const start = bucketOf(p.date, p.period === "week" ? "WEEK" : "MONTH");
    return { from: start, to: p.period === "week" ? addDays(start, 6) : lastOfMonth(start) };
  }
  if (!p.from || !p.to || !YMD.test(p.from) || !YMD.test(p.to) || p.from > p.to) return null;
  if (Number.isNaN(Date.parse(p.from)) || Number.isNaN(Date.parse(p.to))) return null;
  if (addDays(p.from, 366) < p.to) return null;
  return { from: p.from, to: p.to };
}

// ---------------------------------------------------------------------------
// Static guarding: rostered vs delivered, on-time starts, unfilled shifts
// ---------------------------------------------------------------------------

export interface ReportShift {
  id: string;
  siteId: string;
  guardId: string | null;
  status: string;
  startAt: Date;
  endAt: Date;
  clockInAt: Date | null;
  clockOutAt: Date | null;
  workedStart: Date | null;
  workedEnd: Date | null;
}

/** Hours rostered: the scheduled span. */
export const rosteredHours = (s: Pick<ReportShift, "startAt" | "endAt">) => Math.max(0, (s.endAt.getTime() - s.startAt.getTime()) / H);

/**
 * Hours actually delivered on site. Corrected worked times win; otherwise
 * clock-in to clock-out (a shift still running counts up to now, never past
 * its rostered end); a shift marked worked by the office with no times
 * counts as rostered; anything else delivered nothing.
 */
export function deliveredHours(s: ReportShift, now: Date): number {
  if (s.status === "NO_SHOW" || s.status === "CANCELLED" || s.status === "REJECTED" || !s.guardId) return 0;
  let start: Date | null = null, end: Date | null = null;
  if (s.workedStart && s.workedEnd) { start = s.workedStart; end = s.workedEnd; }
  else if (s.clockInAt) {
    start = s.workedStart ?? s.clockInAt;
    end = s.clockOutAt ?? new Date(Math.min(now.getTime(), s.endAt.getTime()));
  } else if (s.status === "WORKED") { start = s.startAt; end = s.endAt; }
  if (!start || !end) return 0;
  return Math.max(0, (end.getTime() - start.getTime()) / H);
}

export type StartState = "on_time" | "late" | "no_clock_in" | "not_measured" | "not_started" | "unfilled";

/**
 * How a shift started: on time when the clock-in was no later than
 * `graceMins` after the rostered start. Shifts with times entered by the
 * office (worked, no clock-in) can't be measured and are left out of the rate.
 */
export function startState(s: ReportShift, graceMins: number, now: Date): StartState {
  if (s.startAt > now) return "not_started";
  if (!s.guardId) return "unfilled";
  if (s.clockInAt) return s.clockInAt.getTime() <= s.startAt.getTime() + graceMins * 60_000 ? "on_time" : "late";
  if (s.status === "WORKED") return "not_measured";
  return "no_clock_in";
}

export interface SiteHours { siteId: string; name: string; shifts: number; rosteredHours: number; deliveredHours: number; deliveredPct: number | null }

export interface GuardingSummary {
  shifts: number;
  rosteredHours: number;
  deliveredHours: number;
  deliveredPct: number | null;
  /** Measured starts (on time + late + no clock-in). */
  starts: number;
  onTime: number;
  late: number;
  noClockIn: number;
  onTimePct: number | null;
  /** Shifts that started with nobody assigned. */
  unfilled: number;
  noShows: number;
  bySite: SiteHours[];
  /** Delivered hours per Monday-start week, by local date of the shift start. */
  byWeek: { week: string; rosteredHours: number; deliveredHours: number }[];
}

const pct = (a: number, b: number) => (b > 0 ? r1((a / b) * 100) : null);

/** Shifts that never were going to run are left out of everything. */
const counted = (s: ReportShift) => s.status !== "CANCELLED" && s.status !== "REJECTED";

export function guardingSummary(shifts: ReportShift[], sites: { id: string; name: string }[], o: { graceMins: number; now: Date; tz: string; from: string; to: string }): GuardingSummary {
  const live = shifts.filter(counted);
  const bySite = new Map<string, SiteHours>(sites.map((x) => [x.id, { siteId: x.id, name: x.name, shifts: 0, rosteredHours: 0, deliveredHours: 0, deliveredPct: null }]));
  const weeks = new Map<string, { rosteredHours: number; deliveredHours: number }>();
  for (let w = bucketOf(o.from, "WEEK"); w <= o.to; w = addDays(w, 7)) weeks.set(w, { rosteredHours: 0, deliveredHours: 0 });
  let ros = 0, del = 0, onTime = 0, late = 0, noClockIn = 0, unfilled = 0, noShows = 0;
  for (const s of live) {
    const r = rosteredHours(s), d = deliveredHours(s, o.now);
    ros += r; del += d;
    const site = bySite.get(s.siteId);
    if (site) { site.shifts++; site.rosteredHours += r; site.deliveredHours += d; }
    const wk = weeks.get(bucketOf(localDate(s.startAt, o.tz), "WEEK"));
    if (wk) { wk.rosteredHours += r; wk.deliveredHours += d; }
    if (s.status === "NO_SHOW") noShows++;
    const st = startState(s, o.graceMins, o.now);
    if (st === "on_time") onTime++;
    else if (st === "late") late++;
    else if (st === "no_clock_in") noClockIn++;
    else if (st === "unfilled") unfilled++;
  }
  const starts = onTime + late + noClockIn;
  return {
    shifts: live.length,
    rosteredHours: r2(ros),
    deliveredHours: r2(del),
    deliveredPct: pct(del, ros),
    starts, onTime, late, noClockIn,
    onTimePct: pct(onTime, starts),
    unfilled, noShows,
    bySite: Array.from(bySite.values())
      .filter((x) => x.shifts > 0)
      .map((x) => ({ ...x, rosteredHours: r2(x.rosteredHours), deliveredHours: r2(x.deliveredHours), deliveredPct: pct(x.deliveredHours, x.rosteredHours) }))
      .sort((a, b) => b.rosteredHours - a.rosteredHours),
    byWeek: Array.from(weeks, ([week, v]) => ({ week, rosteredHours: r2(v.rosteredHours), deliveredHours: r2(v.deliveredHours) })),
  };
}

// ---------------------------------------------------------------------------
// Alarm response vs the client's SLA
// ---------------------------------------------------------------------------

export interface ReportAlarm { id: string; ref: number; siteId: string; type: string; priority: string; triggeredAt: Date; onSceneAt: Date | null; resolvedAt: Date | null; verification: string; outcome: string | null }

/** Minutes from trigger to a guard on scene, or null when nobody attended. */
export const responseMins = (a: Pick<ReportAlarm, "triggeredAt" | "onSceneAt">) =>
  a.onSceneAt ? Math.max(0, (a.onSceneAt.getTime() - a.triggeredAt.getTime()) / 60_000) : null;

export function alarmSummary(alarms: ReportAlarm[], slaMins: number) {
  const attended = alarms.map(responseMins).filter((m): m is number => m !== null).sort((a, b) => a - b);
  const within = attended.filter((m) => m <= slaMins).length;
  const median = attended.length ? (attended.length % 2 ? attended[(attended.length - 1) / 2] : (attended[attended.length / 2 - 1] + attended[attended.length / 2]) / 2) : null;
  return {
    total: alarms.length,
    attended: attended.length,
    notAttended: alarms.length - attended.length,
    slaMins,
    withinSla: within,
    withinSlaPct: pct(within, attended.length),
    avgMins: attended.length ? r1(attended.reduce((a, b) => a + b, 0) / attended.length) : null,
    medianMins: median === null ? null : r1(median),
    falseAlarms: alarms.filter((a) => a.verification === "FALSE_ALARM").length,
  };
}

// ---------------------------------------------------------------------------
// Patrols vs the client's completion SLA
// ---------------------------------------------------------------------------

export interface ReportPatrolJob { id: string; status: string; stopCount: number; scanned: number }

export function patrolSummary(jobs: ReportPatrolJob[], slaPct: number) {
  const stops = jobs.reduce((n, j) => n + j.stopCount, 0);
  const scanned = jobs.reduce((n, j) => n + Math.min(j.scanned, j.stopCount), 0);
  const completionPct = pct(scanned, stops);
  return {
    jobs: jobs.length,
    completed: jobs.filter((j) => j.status === "COMPLETED").length,
    partial: jobs.filter((j) => j.status === "PARTIAL").length,
    missed: jobs.filter((j) => j.status === "MISSED").length,
    stops, scanned, completionPct, slaPct,
    metSla: completionPct === null ? null : completionPct >= slaPct,
  };
}

/** Count by a key, largest first. */
export function countBy<T>(rows: T[], key: (r: T) => string): { key: string; count: number }[] {
  const m = new Map<string, number>();
  for (const r of rows) m.set(key(r), (m.get(key(r)) ?? 0) + 1);
  return Array.from(m, ([k, count]) => ({ key: k, count })).sort((a, b) => b.count - a.count || a.key.localeCompare(b.key));
}

/** A short, single-paragraph summary of a narrative for the client's copy. */
export function summarise(text: string, max = 220): string {
  const t = text.replace(/\s+/g, " ").trim();
  if (t.length <= max) return t;
  const cut = t.slice(0, max);
  const sp = cut.lastIndexOf(" ");
  return `${(sp > max * 0.6 ? cut.slice(0, sp) : cut).replace(/[,;:.\s]+$/, "")}…`;
}
