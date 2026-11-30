// Lone worker welfare checks: the pure half. A guard on a location with a
// welfare interval checks in every N minutes while clocked in. The safety
// job (app/api/cron/safety) and the staff app share these rules.
//
//   due                      dueAt                 dueAt + remind        dueAt + escalate
//   |--- UPCOMING -----------|--- DUE ---------------|--- REMIND -----------|--- ESCALATE ...
//
// At REMIND the worker gets a reminder (push and text); at ESCALATE the
// company's safety contacts are alerted. Each happens once per check.

export const WELFARE_DEFAULT_KEY = "welfare_default_mins";
export const WELFARE_REMIND_KEY = "welfare_remind_mins";
export const WELFARE_ESCALATE_KEY = "welfare_escalate_mins";
export const SAFETY_PHONES_KEY = "safety_alert_phones";

/** Intervals offered in the console (minutes). */
export const WELFARE_INTERVALS = [15, 30, 45, 60, 90, 120, 180, 240] as const;
export const MIN_INTERVAL = 10;
export const MAX_INTERVAL = 480;

export interface WelfareConfig {
  /** Minutes between check-ins; 0 means off. */
  intervalMins: number;
  /** Minutes after a check falls due before the worker is reminded. */
  remindAfterMins: number;
  /** Minutes after a check falls due before managers are alerted. */
  escalateAfterMins: number;
}

export const DEFAULT_REMIND_MINS = 5;
export const DEFAULT_ESCALATE_MINS = 10;

const int = (v: string | null | undefined): number | null => (v != null && /^\d{1,4}$/.test(v.trim()) ? Number(v.trim()) : null);

/** Clamp an interval to the allowed range; 0 (or anything unusable) is off. */
export function normaliseInterval(n: number | null | undefined): number {
  if (n == null || !Number.isFinite(n) || n <= 0) return 0;
  return Math.max(MIN_INTERVAL, Math.min(MAX_INTERVAL, Math.round(n)));
}

/**
 * The welfare settings for one location: the location's own interval when set
 * (0 = off there), else the company default. Reminder and escalation delays
 * come from the company settings; escalation is always after the reminder.
 */
export function resolveWelfareConfig(company: Record<string, string | undefined>, siteIntervalMins: number | null | undefined): WelfareConfig {
  const intervalMins = normaliseInterval(siteIntervalMins != null ? siteIntervalMins : int(company[WELFARE_DEFAULT_KEY]) ?? 0);
  const remind = Math.min(120, int(company[WELFARE_REMIND_KEY]) ?? DEFAULT_REMIND_MINS);
  const escalate = Math.min(240, int(company[WELFARE_ESCALATE_KEY]) ?? DEFAULT_ESCALATE_MINS);
  return { intervalMins, remindAfterMins: remind, escalateAfterMins: Math.max(remind + 1, escalate) };
}

const MIN = 60_000;

/** When the next check-in is due: an interval after the last check-in, or after clocking in. */
export function nextDueAt(clockInAt: Date, lastCheckAt: Date | null, intervalMins: number): Date {
  const from = lastCheckAt && lastCheckAt > clockInAt ? lastCheckAt : clockInAt;
  return new Date(from.getTime() + intervalMins * MIN);
}

export type WelfareStage = "UPCOMING" | "DUE" | "REMIND" | "ESCALATE";

export function welfareStage(dueAt: Date, now: Date, cfg: Pick<WelfareConfig, "remindAfterMins" | "escalateAfterMins">): WelfareStage {
  const late = now.getTime() - dueAt.getTime();
  if (late < 0) return "UPCOMING";
  if (late < cfg.remindAfterMins * MIN) return "DUE";
  if (late < cfg.escalateAfterMins * MIN) return "REMIND";
  return "ESCALATE";
}

export interface WelfareShift {
  clockInAt: Date | null;
  clockOutAt: Date | null;
  endAt: Date;
}

/**
 * Whether a shift needs welfare checks right now: clocked in, not clocked
 * out, and the next check falls before the rostered end (no check is asked
 * for after the shift should have finished; missing clock-outs are the
 * attendance job's business).
 */
export function welfareApplies(s: WelfareShift, cfg: WelfareConfig, dueAt: Date | null): boolean {
  if (!cfg.intervalMins || !s.clockInAt || s.clockOutAt) return false;
  return !dueAt || dueAt.getTime() <= s.endAt.getTime();
}

export interface WelfareStatus {
  dueAt: string;
  stage: WelfareStage;
  intervalMins: number;
  lastCheckAt: string | null;
  minutesLate: number;
}

/** What the staff app and the safety board show for one clocked-in shift (null: no checks). */
export function welfareStatus(s: WelfareShift, lastCheckAt: Date | null, cfg: WelfareConfig, now: Date): WelfareStatus | null {
  if (!cfg.intervalMins || !s.clockInAt || s.clockOutAt) return null;
  const due = nextDueAt(s.clockInAt, lastCheckAt, cfg.intervalMins);
  if (!welfareApplies(s, cfg, due)) return null;
  return {
    dueAt: due.toISOString(),
    stage: welfareStage(due, now, cfg),
    intervalMins: cfg.intervalMins,
    lastCheckAt: lastCheckAt?.toISOString() ?? null,
    minutesLate: Math.max(0, Math.floor((now.getTime() - due.getTime()) / MIN)),
  };
}

/** The phone sends the time a check-in happened; never in the future, never before the shift. */
export function clampCheckTime(at: Date, now: Date, clockInAt: Date): Date {
  if (at > now) return now;
  if (at < clockInAt) return clockInAt;
  return at;
}

export const reminderText = (firstName: string, site: string) =>
  `Hi ${firstName}, your welfare check-in at ${site} is overdue. Open the Vigilo app and tap "I'm OK", or call your manager.`;

export const escalationText = (name: string, site: string, minutesLate: number, phone: string) =>
  `Vigilo safety: ${name} has missed a welfare check-in at ${site} (${minutesLate} min overdue). Call them on ${phone}.`;
