import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { guardCompliance } from "@/lib/licences";
import { periodFor, shiftPeriod } from "@/lib/payroll";
import { todayIn } from "@/lib/date";
import { getPaySettings, periodBounds } from "@/lib/server/payroll";
import { checklistProgress, expiryState } from "@/lib/hr";
import { emergencyContacts, hasHrAccess, requireEmployee, ymd } from "@/lib/server/hr";

export const dynamic = "force-dynamic";

const H = 3_600_000;
const r2 = (n: number) => Math.round(n * 100) / 100;

/**
 * The employee record's summary tabs (overview, training, schedule,
 * timesheets): one request, nothing HR-restricted except the onboarding
 * progress, which is only included for admins with HR access.
 */
export async function GET(_req: Request, { params }: { params: { id: string } }) {
  const r = await requireEmployee(params.id, { hr: false });
  if ("error" in r) return r.error;
  const { auth, guard } = r;
  const now = new Date();
  const pay = await getPaySettings(auth.companyId);
  const today = todayIn(pay.tz, now);
  const period = periodFor(today, pay.frequency, pay.anchor);
  const prev = shiftPeriod(period, -1);
  const { from, to } = periodBounds(period.start, period.end, pay.tz);
  const prevB = periodBounds(prev.start, prev.end, pay.tz);
  const hr = await hasHrAccess(auth);

  const [licences, upcoming, periodShifts, recentTimesheets, enrollments, leave, contacts, checklist, profile, docs] = await Promise.all([
    prisma.licence.findMany({ where: { guardId: guard.id }, select: { type: true, expiryDate: true, verification: true } }),
    prisma.shift.findMany({
      where: { guardId: guard.id, status: { notIn: ["CANCELLED", "REJECTED"] }, endAt: { gte: now }, startAt: { lte: new Date(now.getTime() + 42 * 24 * H) } },
      orderBy: { startAt: "asc" }, take: 60,
      select: { id: true, startAt: true, endAt: true, status: true, breakMins: true, publishedAt: true, rosterId: true, site: { select: { id: true, name: true } }, roster: { select: { name: true } } },
    }),
    prisma.shift.findMany({
      where: { guardId: guard.id, status: { notIn: ["CANCELLED", "REJECTED"] }, startAt: { gte: prevB.from, lt: to } },
      select: { startAt: true, endAt: true, workedStart: true, workedEnd: true, breakMins: true, status: true, tsStatus: true },
    }),
    prisma.shift.findMany({
      where: { guardId: guard.id, status: { in: ["WORKED", "CONFIRMED"] }, startAt: { lte: now } },
      orderBy: { startAt: "desc" }, take: 20,
      select: { id: true, startAt: true, endAt: true, workedStart: true, workedEnd: true, breakMins: true, tsStatus: true, payRunId: true, site: { select: { name: true } } },
    }),
    prisma.enrollment.findMany({ where: { guardId: guard.id, companyId: auth.companyId }, include: { course: { select: { title: true, category: true, mandatory: true } } }, orderBy: { createdAt: "desc" } }),
    prisma.leaveRequest.findMany({ where: { guardId: guard.id }, orderBy: { startDate: "desc" }, take: 20 }),
    emergencyContacts(guard),
    hr ? prisma.hrChecklistItem.findMany({ where: { guardId: guard.id }, select: { kind: true, completedAt: true, dueAt: true } }) : Promise.resolve([]),
    hr ? prisma.employeeProfile.findUnique({ where: { guardId: guard.id }, select: { positionTitle: true, startDate: true, visaExpiry: true } }) : Promise.resolve(null),
    hr ? prisma.employeeDocument.findMany({ where: { guardId: guard.id }, select: { expiryDate: true, requiresAcknowledgement: true, acknowledgedAt: true } }) : Promise.resolve([]),
  ]);

  const hoursOf = (s: { startAt: Date; endAt: Date; workedStart?: Date | null; workedEnd?: Date | null; breakMins: number }) => {
    const a = s.workedStart ?? s.startAt, b = s.workedEnd ?? s.endAt;
    return Math.max(0, (b.getTime() - a.getTime()) / H - s.breakMins / 60);
  };
  const sum = (rows: typeof periodShifts, f: (s: (typeof periodShifts)[number]) => boolean) => r2(rows.filter(f).reduce((n, s) => n + hoursOf(s), 0));
  const inCur = (s: { startAt: Date }) => s.startAt >= from && s.startAt < to;
  const inPrev = (s: { startAt: Date }) => s.startAt >= prevB.from && s.startAt < prevB.to;

  const compliance = guardCompliance(licences, now);
  const onb = checklist.filter((c) => c.kind === "ONBOARDING");
  return NextResponse.json({
    hrAccess: hr,
    compliance,
    period: {
      ...period,
      frequency: pay.frequency,
      rostered: sum(periodShifts, (s) => inCur(s)),
      worked: sum(periodShifts, (s) => inCur(s) && (s.status === "WORKED" || s.status === "CONFIRMED") && s.startAt <= now),
      approved: sum(periodShifts, (s) => inCur(s) && s.tsStatus === "APPROVED"),
      previous: { ...prev, worked: sum(periodShifts, (s) => inPrev(s) && (s.status === "WORKED" || s.status === "CONFIRMED")), approved: sum(periodShifts, (s) => inPrev(s) && s.tsStatus === "APPROVED") },
      maxWeeklyHours: guard.maxWeeklyHours,
      minWeeklyHours: guard.minWeeklyHours,
    },
    upcoming: upcoming.map((s) => ({ ...s, hours: r2(hoursOf(s)) })),
    timesheets: recentTimesheets.map((s) => ({ id: s.id, startAt: s.startAt, site: s.site.name, hours: r2(hoursOf(s)), tsStatus: s.tsStatus, paid: Boolean(s.payRunId) })),
    training: enrollments.map((e) => ({
      id: e.id, title: e.course.title, category: e.course.category, mandatory: e.course.mandatory, status: e.status,
      dueAt: ymd(e.dueAt), completedAt: e.completedAt, expiresAt: ymd(e.expiresAt), score: e.score, attempts: e.attempts,
      overdue: e.status !== "PASSED" && Boolean(e.dueAt && e.dueAt < now),
      expired: e.status === "PASSED" && Boolean(e.expiresAt && e.expiresAt < now),
    })),
    leave: leave.map((l) => ({ ...l, startDate: ymd(l.startDate), endDate: ymd(l.endDate) })),
    emergencyContacts: contacts,
    hr: hr
      ? {
          positionTitle: profile?.positionTitle ?? null,
          startDate: ymd(profile?.startDate),
          visaExpiry: ymd(profile?.visaExpiry),
          visaState: expiryState(profile?.visaExpiry, now),
          onboarding: onb.length ? checklistProgress(onb, now) : null,
          documentsExpiring: docs.filter((d) => { const s = expiryState(d.expiryDate, now); return s === "EXPIRED" || s === "EXPIRING"; }).length,
          awaitingAcknowledgement: docs.filter((d) => d.requiresAcknowledgement && !d.acknowledgedAt).length,
        }
      : null,
  });
}
