// The rules for clocking in and out and taking breaks, as pure functions over
// a shift's attendance state. The staff app's buttons, QR clock-in and the
// offline replay all go through decideOp, so they agree on what's allowed.

/** Guards may clock in from this long before the rostered start. */
export const EARLY_CLOCK_IN_MS = 30 * 60_000;
/** ...and clock out until this long after the rostered end. */
export const LATE_CLOCK_OUT_MS = 6 * 3_600_000;
/** Offline actions are accepted this long after they happened... */
export const OFFLINE_MAX_AGE_MS = 12 * 3_600_000;
/** ...and this far in the future, for phones whose clock runs a little fast. */
export const OFFLINE_CLOCK_SKEW_MS = 2 * 60_000;
/** Most offline actions accepted in one sync. */
export const OFFLINE_MAX_OPS = 50;

export type AttendanceOp = "clock-in" | "clock-out" | "break-start" | "break-end";
export const ATTENDANCE_OPS: readonly AttendanceOp[] = ["clock-in", "clock-out", "break-start", "break-end"];

export interface BreakState { startAt: Date; endAt: Date | null; paid?: boolean }

export interface AttendanceState {
  status: string;
  startAt: Date;
  endAt: Date;
  clockInAt: Date | null;
  clockOutAt: Date | null;
  breaks: BreakState[];
}

export type Decision = { ok: true } | { ok: false; message: string };

export const openBreak = (s: Pick<AttendanceState, "breaks">) => s.breaks.find((b) => !b.endAt) ?? null;

/** Whether `op` at time `at` is allowed on a shift in state `s`. */
export function decideOp(op: AttendanceOp, at: Date, s: AttendanceState): Decision {
  const t = at.getTime();
  const no = (message: string): Decision => ({ ok: false, message });
  if (op === "clock-in") {
    if (s.clockInAt) return no("You have already clocked in.");
    if (s.status !== "CONFIRMED") return no("Confirm this shift before clocking in.");
    if (t < s.startAt.getTime() - EARLY_CLOCK_IN_MS) return no("You can clock in from 30 minutes before the shift starts.");
    if (t >= s.endAt.getTime()) return no("This shift has already ended. Ask the office to enter your times.");
    return { ok: true };
  }
  const onShift = Boolean(s.clockInAt && !s.clockOutAt);
  if (!onShift) return no("You are not clocked in to this shift.");
  if (t < (s.clockInAt as Date).getTime()) return no("That time is before you clocked in.");
  const open = openBreak(s);
  if (op === "clock-out") {
    if (t > s.endAt.getTime() + LATE_CLOCK_OUT_MS) return no("This shift ended too long ago. Ask the office to close it.");
    if (open && t < open.startAt.getTime()) return no("That time is before your break started.");
    return { ok: true };
  }
  if (op === "break-start") {
    if (open) return no("You're already on a break.");
    const last = s.breaks.reduce<number>((m, b) => Math.max(m, (b.endAt ?? b.startAt).getTime()), 0);
    if (t < last) return no("That time overlaps a break you've already recorded.");
    return { ok: true };
  }
  // break-end
  if (!open) return no("You're not on a break.");
  if (t < open.startAt.getTime()) return no("That time is before your break started.");
  return { ok: true };
}

/** State after applying an allowed op (closes an open break on clock-out). */
export function applyOp(op: AttendanceOp, at: Date, s: AttendanceState): AttendanceState {
  const breaks = s.breaks.map((b) => ({ ...b }));
  const open = breaks.find((b) => !b.endAt);
  switch (op) {
    case "clock-in": return { ...s, clockInAt: at, breaks };
    case "clock-out":
      if (open) open.endAt = at;
      return { ...s, clockOutAt: at, status: "WORKED", breaks };
    case "break-start": return { ...s, breaks: [...breaks, { startAt: at, endAt: null, paid: false }] };
    case "break-end":
      if (open) open.endAt = at;
      return { ...s, breaks };
  }
}

/** Unpaid break minutes recorded, rounded; null when no breaks were recorded. */
export function recordedBreakMins(breaks: BreakState[], until?: Date): number | null {
  if (!breaks.length) return null;
  let ms = 0;
  for (const b of breaks) {
    if (b.paid) continue;
    const end = b.endAt ?? until;
    if (!end) continue;
    ms += Math.max(0, end.getTime() - b.startAt.getTime());
  }
  return Math.round(ms / 60_000);
}

/** Paid start: arriving early isn't paid, arriving late is. */
export function paidStart(clockIn: Date, rosteredStart: Date): Date {
  return clockIn > rosteredStart ? clockIn : rosteredStart;
}

// ---- offline replay

export interface OfflineOp {
  id: string;
  op: AttendanceOp;
  shiftId: string;
  at: string | Date;
  lat?: number | null;
  lng?: number | null;
  accuracy?: number | null;
}

export type TimeCheck = { ok: true; at: Date } | { ok: false; message: string };

/** Device times are trusted only within 12 hours back and 2 minutes ahead. */
export function checkDeviceTime(at: string | Date, now: Date): TimeCheck {
  const d = at instanceof Date ? at : new Date(at);
  if (Number.isNaN(d.getTime())) return { ok: false, message: "This was saved without a valid time." };
  if (d.getTime() > now.getTime() + OFFLINE_CLOCK_SKEW_MS) {
    return { ok: false, message: "This phone's clock is ahead of the real time, so the saved time can't be used. Ask the office to enter it." };
  }
  if (d.getTime() < now.getTime() - OFFLINE_MAX_AGE_MS) {
    return { ok: false, message: "This was saved on your phone more than 12 hours ago, so it can't be sent now. Ask the office to enter it." };
  }
  return { ok: true, at: d };
}

export interface PlannedOp<T extends OfflineOp = OfflineOp> { op: T; at: Date }
export interface SyncPlan<T extends OfflineOp = OfflineOp> {
  /** In the order they happened. */
  apply: PlannedOp<T>[];
  rejected: { id: string; message: string }[];
  /** Repeats of an id already in this batch. */
  duplicates: string[];
}

const OP_ORDER: Record<AttendanceOp, number> = { "clock-in": 0, "break-start": 1, "break-end": 2, "clock-out": 3 };

/**
 * Sort a batch of offline actions into the order they happened, dropping
 * repeats and anything with an untrustworthy time. Ties (same timestamp)
 * fall back to the natural order of a shift.
 */
export function planSync<T extends OfflineOp>(ops: T[], now: Date): SyncPlan<T> {
  const seen = new Set<string>();
  const plan: SyncPlan<T> = { apply: [], rejected: [], duplicates: [] };
  for (const op of ops) {
    if (seen.has(op.id)) { plan.duplicates.push(op.id); continue; }
    seen.add(op.id);
    const t = checkDeviceTime(op.at, now);
    if (!t.ok) plan.rejected.push({ id: op.id, message: t.message });
    else plan.apply.push({ op, at: t.at });
  }
  plan.apply.sort((a, b) => a.at.getTime() - b.at.getTime() || OP_ORDER[a.op.op] - OP_ORDER[b.op.op]);
  return plan;
}

/**
 * Whether a replayed op is already reflected in the shift, e.g. it was sent
 * once, applied, and the reply never reached the phone. Matches on the exact
 * time recorded, which only an earlier replay of the same op would produce.
 */
export function alreadyApplied(op: AttendanceOp, at: Date, s: AttendanceState): boolean {
  const t = at.getTime();
  const same = (d: Date | null | undefined) => Boolean(d && Math.abs(d.getTime() - t) < 1000);
  switch (op) {
    case "clock-in": return same(s.clockInAt);
    case "clock-out": return same(s.clockOutAt);
    case "break-start": return s.breaks.some((b) => same(b.startAt));
    case "break-end": return s.breaks.some((b) => same(b.endAt));
  }
}
