// Live attendance picture for one company: who is on duty now, who is late
// or hasn't clocked in, shifts with nobody assigned, and coverage per site.
// Everything is derived from rostered shifts and real clock events.

import { prisma } from "@/lib/prisma";

const MIN = 60_000;
export const LATE_AFTER_MINS = 5; // grace before a guard counts as late
export const MISSED_AFTER_MINS = 15; // after this, a missing clock-in is "missed"

export type LiveIssue =
  | { kind: "MISSED_CLOCK_IN" | "LATE"; shiftId: string; guardId: string; guardName: string; phone: string; siteId: string; siteName: string; start: string; end: string; minutes: number }
  | { kind: "NO_CLOCK_OUT"; shiftId: string; guardId: string; guardName: string; phone: string; siteId: string; siteName: string; start: string; end: string; minutes: number }
  | { kind: "UNFILLED"; shiftId: string; rosterId: string; siteId: string; siteName: string; start: string; end: string; minutes: number }
  | { kind: "UNCONFIRMED"; shiftId: string; rosterId: string; guardId: string; guardName: string; phone: string; siteId: string; siteName: string; start: string; end: string; minutes: number };

export async function livePicture(companyId: string, now: Date = new Date()) {
  const from = new Date(now.getTime() - 16 * 60 * MIN);
  const to = new Date(now.getTime() + 24 * 60 * MIN);
  const shifts = await prisma.shift.findMany({
    where: {
      roster: { companyId },
      status: { notIn: ["CANCELLED", "REJECTED"] },
      startAt: { lt: to },
      endAt: { gt: from },
    },
    select: {
      id: true, rosterId: true, guardId: true, siteId: true, startAt: true, endAt: true, status: true, clockInAt: true, clockOutAt: true, role: true,
      guard: { select: { firstName: true, lastName: true, phone: true } },
      site: { select: { name: true } },
    },
    orderBy: { startAt: "asc" },
  });

  const t = now.getTime();
  const mins = (d: Date) => Math.round((t - d.getTime()) / MIN);
  const iso = (d: Date) => d.toISOString();
  const onDuty: { shiftId: string; guardId: string; guardName: string; phone: string; siteId: string; siteName: string; clockIn: string; end: string; role: string | null }[] = [];
  const issues: LiveIssue[] = [];
  const upcoming: { shiftId: string; guardName: string | null; siteName: string; start: string; status: string }[] = [];
  const coverage = new Map<string, { siteId: string; siteName: string; rostered: number; present: number }>();

  for (const s of shifts) {
    const g = s.guard;
    const name = g ? `${g.firstName} ${g.lastName}` : "";
    const base = { shiftId: s.id, siteId: s.siteId, siteName: s.site.name, start: iso(s.startAt), end: iso(s.endAt) };
    const inProgress = s.startAt.getTime() <= t && s.endAt.getTime() > t;
    const clockedIn = Boolean(s.clockInAt && !s.clockOutAt);

    if (inProgress) {
      const c = coverage.get(s.siteId) ?? { siteId: s.siteId, siteName: s.site.name, rostered: 0, present: 0 };
      c.rostered++;
      if (clockedIn) c.present++;
      coverage.set(s.siteId, c);
    }
    if (clockedIn && s.guardId) onDuty.push({ ...base, guardId: s.guardId, guardName: name, phone: g!.phone, clockIn: iso(s.clockInAt!), role: s.role });

    if (!s.guardId) {
      if (s.endAt.getTime() > t && s.startAt.getTime() < t + 12 * 60 * MIN) issues.push({ kind: "UNFILLED", ...base, rosterId: s.rosterId, minutes: -mins(s.startAt) });
      if (s.startAt.getTime() > t && s.startAt.getTime() <= t + 4 * 60 * MIN) upcoming.push({ shiftId: s.id, guardName: null, siteName: s.site.name, start: iso(s.startAt), status: s.status });
      continue;
    }
    const late = mins(s.startAt);
    if (!s.clockInAt && inProgress && late >= LATE_AFTER_MINS) {
      issues.push({ kind: late >= MISSED_AFTER_MINS ? "MISSED_CLOCK_IN" : "LATE", ...base, guardId: s.guardId, guardName: name, phone: g!.phone, minutes: late });
    }
    if (s.clockInAt && !s.clockOutAt && mins(s.endAt) >= MISSED_AFTER_MINS) {
      issues.push({ kind: "NO_CLOCK_OUT", ...base, guardId: s.guardId, guardName: name, phone: g!.phone, minutes: mins(s.endAt) });
    }
    if (s.status === "PENDING" && s.startAt.getTime() > t && s.startAt.getTime() < t + 12 * 60 * MIN) {
      issues.push({ kind: "UNCONFIRMED", ...base, rosterId: s.rosterId, guardId: s.guardId, guardName: name, phone: g!.phone, minutes: -mins(s.startAt) });
    }
    if (s.startAt.getTime() > t && s.startAt.getTime() <= t + 4 * 60 * MIN) {
      upcoming.push({ shiftId: s.id, guardName: name || null, siteName: s.site.name, start: iso(s.startAt), status: s.status });
    }
  }

  const order = { MISSED_CLOCK_IN: 0, NO_CLOCK_OUT: 1, UNFILLED: 2, LATE: 3, UNCONFIRMED: 4 } as const;
  issues.sort((a, b) => order[a.kind] - order[b.kind] || a.start.localeCompare(b.start));
  const sites = Array.from(coverage.values()).sort((a, b) => a.present / a.rostered - b.present / b.rostered || a.siteName.localeCompare(b.siteName));
  // What the attendance job has texted about in the last 12 hours.
  const alertRows = await prisma.attendanceAlert.findMany({ where: { companyId, createdAt: { gte: new Date(now.getTime() - 12 * 3600_000) } }, orderBy: { createdAt: "desc" }, take: 30 });
  const alertShifts = new Map((await prisma.shift.findMany({ where: { id: { in: alertRows.map((a) => a.shiftId) } }, select: { id: true, site: { select: { name: true } }, guard: { select: { firstName: true, lastName: true } } } })).map((s) => [s.id, s]));
  const alerts = alertRows.map((a) => {
    const s = alertShifts.get(a.shiftId);
    return { id: a.id, kind: a.kind, at: iso(a.createdAt), sentTo: a.sentTo, siteName: s?.site.name ?? "", guardName: s?.guard ? `${s.guard.firstName} ${s.guard.lastName}` : "" };
  });
  return {
    at: iso(now),
    alerts,
    counts: {
      onDuty: onDuty.length,
      rosteredNow: sites.reduce((n, s) => n + s.rostered, 0),
      late: issues.filter((i) => i.kind === "LATE").length,
      missed: issues.filter((i) => i.kind === "MISSED_CLOCK_IN").length,
      noClockOut: issues.filter((i) => i.kind === "NO_CLOCK_OUT").length,
      unfilled: issues.filter((i) => i.kind === "UNFILLED").length,
      unconfirmed: issues.filter((i) => i.kind === "UNCONFIRMED").length,
      sitesShort: sites.filter((s) => s.present < s.rostered).length,
    },
    onDuty,
    issues,
    upcoming,
    sites,
  };
}
