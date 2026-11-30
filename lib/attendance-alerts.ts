// Which attendance problems a shift has right now. Pure, so the cron job and
// the tests share one definition.

export type AlertKind = "NO_CLOCK_IN" | "LATE" | "NO_CLOCK_OUT" | "EARLY_FINISH" | "OFF_SITE";

export interface AlertShift {
  startAt: Date;
  endAt: Date;
  clockInAt: Date | null;
  clockOutAt: Date | null;
  offSite: boolean;
}

export interface AlertOptions {
  /** Minutes after the start before someone counts as late. */
  graceMins: number;
  /** Minutes after the end before a missing clock-out is reported. */
  clockOutGraceMins?: number;
  /** Leaving this many minutes or more before the end is an early finish. */
  earlyMins?: number;
}

export function attendanceProblems(s: AlertShift, now: Date, o: AlertOptions): AlertKind[] {
  const out: AlertKind[] = [];
  const grace = o.graceMins * 60_000;
  const start = s.startAt.getTime();
  const end = s.endAt.getTime();
  const t = now.getTime();
  if (!s.clockInAt) {
    if (t > start + grace && t < end) out.push("NO_CLOCK_IN");
    return out;
  }
  if (s.clockInAt.getTime() > start + grace) out.push("LATE");
  if (s.offSite) out.push("OFF_SITE");
  if (!s.clockOutAt) {
    if (t > end + (o.clockOutGraceMins ?? 30) * 60_000) out.push("NO_CLOCK_OUT");
  } else if (s.clockOutAt.getTime() <= end - (o.earlyMins ?? 15) * 60_000) {
    out.push("EARLY_FINISH");
  }
  return out;
}

const hm = (d: Date, tz: string) => d.toLocaleTimeString("en-AU", { timeZone: tz, hour: "numeric", minute: "2-digit" });

export function alertText(kind: AlertKind, x: { name: string; site: string; startAt: Date; endAt: Date; clockInAt: Date | null; clockOutAt: Date | null; tz: string }) {
  switch (kind) {
    case "NO_CLOCK_IN": return `${x.name} hasn't clocked in at ${x.site} (shift started ${hm(x.startAt, x.tz)}).`;
    case "LATE": return `${x.name} clocked in late at ${x.site}: ${hm(x.clockInAt!, x.tz)} for a ${hm(x.startAt, x.tz)} start.`;
    case "NO_CLOCK_OUT": return `${x.name} hasn't clocked out at ${x.site} (shift ended ${hm(x.endAt, x.tz)}).`;
    case "EARLY_FINISH": return `${x.name} clocked out early at ${x.site}: ${hm(x.clockOutAt!, x.tz)}, rostered until ${hm(x.endAt, x.tz)}.`;
    case "OFF_SITE": return `${x.name} clocked in away from ${x.site}. Check the timesheet.`;
  }
}
