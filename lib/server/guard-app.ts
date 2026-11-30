import type { Prisma } from "@prisma/client";
import { decideOp, EARLY_CLOCK_IN_MS, LATE_CLOCK_OUT_MS, openBreak, type AttendanceState } from "@/lib/attendance/rules";

export { EARLY_CLOCK_IN_MS, LATE_CLOCK_OUT_MS };

export const guardShiftInclude = {
  site: { select: { id: true, name: true, address: true, contactName: true, contactPhone: true, latitude: true, qrSecret: true } },
  breaks: { orderBy: { startAt: "asc" }, select: { id: true, startAt: true, endAt: true, paid: true } },
  adjustments: { orderBy: { createdAt: "desc" }, take: 1, select: { id: true, status: true, createdAt: true, decisionNote: true } },
} satisfies Prisma.ShiftInclude;

type ShiftRow = Prisma.ShiftGetPayload<{ include: typeof guardShiftInclude }>;

/** Staff can ask for times to be fixed on shifts that started within this long. */
export const ADJUSTMENT_WINDOW_MS = 35 * 86_400_000;

export function serialiseGuardShift(s: ShiftRow, now: Date = new Date()) {
  const onShift = Boolean(s.clockInAt && !s.clockOutAt);
  const state: AttendanceState = { status: s.status, startAt: s.startAt, endAt: s.endAt, clockInAt: s.clockInAt, clockOutAt: s.clockOutAt, breaks: s.breaks };
  const can = (op: Parameters<typeof decideOp>[0]) => decideOp(op, now, state).ok;
  const latest = s.adjustments[0] ?? null;
  const { latitude, qrSecret, ...site } = s.site;
  return {
    id: s.id,
    startAt: s.startAt,
    endAt: s.endAt,
    status: s.status,
    role: s.role,
    notes: s.notes,
    site,
    // Whether the site checks location on clock-in, and has QR clock-in set up.
    siteChecksLocation: latitude != null,
    siteHasQr: Boolean(qrSecret),
    clockInAt: s.clockInAt,
    clockOutAt: s.clockOutAt,
    clockInMethod: s.clockInMethod,
    clockOutMethod: s.clockOutMethod,
    offSite: s.offSite,
    recordedOffline: s.recordedOffline,
    workedStart: s.workedStart,
    workedEnd: s.workedEnd,
    breakMins: s.breakMins,
    breaks: s.breaks.map((b) => ({ id: b.id, startAt: b.startAt, endAt: b.endAt, paid: b.paid })),
    onShift,
    onBreak: onShift && Boolean(openBreak(state)),
    canRespond: s.status === "PENDING" && s.startAt > now,
    canClockIn: can("clock-in"),
    canClockOut: can("clock-out"),
    canStartBreak: can("break-start"),
    canEndBreak: can("break-end"),
    adjustment: latest,
    canRequestAdjustment:
      s.startAt < now &&
      // Still clocked in long after the end (forgot to clock out) counts too.
      (!onShift || !can("clock-out")) &&
      ["CONFIRMED", "WORKED", "NO_SHOW"].includes(s.status) &&
      !s.payRunId &&
      now.getTime() - s.startAt.getTime() <= ADJUSTMENT_WINDOW_MS &&
      latest?.status !== "PENDING",
  };
}
