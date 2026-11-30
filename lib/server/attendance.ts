import { prisma } from "@/lib/prisma";
import { logChanges } from "@/lib/server/shift-history";
import { fmtInTz } from "@/lib/date";
import { checkLocation, formatDistance, GEOFENCE_SETTING_KEY, isValidFix, offSiteMessage, parseGeofenceMode, type GeofenceMode } from "@/lib/attendance/geo";
import { alreadyApplied, decideOp, paidStart, recordedBreakMins, type AttendanceOp, type AttendanceState } from "@/lib/attendance/rules";
import { postOrderGate } from "@/lib/server/field-ops/post-orders";
import { POST_ORDERS_REQUIRED } from "@/lib/field-ops/post-orders";

export type ClockMethod = "GPS" | "QR" | "KIOSK" | "OFFLINE";

export async function geofenceMode(companyId: string): Promise<GeofenceMode> {
  const row = await prisma.setting.findUnique({ where: { companyId_key: { companyId, key: GEOFENCE_SETTING_KEY } } });
  return parseGeofenceMode(row?.value);
}

const attendanceInclude = {
  site: { select: { id: true, name: true, companyId: true, latitude: true, longitude: true, geofenceM: true } },
  breaks: { orderBy: { startAt: "asc" as const } },
};

export interface AttendanceInput {
  companyId: string;
  guardId: string;
  shiftId: string;
  op: AttendanceOp;
  at: Date;
  method: ClockMethod;
  lat?: number | null;
  lng?: number | null;
  accuracy?: number | null;
  /** Replayed from the phone's offline queue: never refused for location, marked recordedOffline. */
  offline?: boolean;
  /** Client-generated id; an op already applied with this id is not applied again. */
  opId?: string;
}

export type AttendanceResult =
  | { ok: true; duplicate?: boolean; geo: { distanceM: number | null; onSite: boolean | null; checked: boolean } }
  | { ok: false; status: number; message: string; details?: { code: string; [k: string]: unknown } };

const LABEL: Record<AttendanceOp, { action: string; verb: string }> = {
  "clock-in": { action: "CLOCK_IN", verb: "clocked in" },
  "clock-out": { action: "CLOCK_OUT", verb: "clocked out" },
  "break-start": { action: "BREAK_START", verb: "started a break" },
  "break-end": { action: "BREAK_END", verb: "ended a break" },
};

class Conflict extends Error {}

/**
 * Clock in, clock out, start or end a break on one of the guard's shifts.
 * Checks the shift's state (lib/attendance/rules.ts), the geofence for
 * clock-in/out, writes the change and records it in the shift history.
 */
export async function performAttendance(input: AttendanceInput): Promise<AttendanceResult> {
  const { companyId, guardId, op, at, method, offline = false, opId } = input;
  const shift = await prisma.shift.findFirst({
    where: { id: input.shiftId, guardId, publishedAt: { not: null }, site: { companyId } },
    include: attendanceInclude,
  });
  if (!shift) return { ok: false, status: 404, message: "Shift not found" };
  const noGeo = { distanceM: null, onSite: null, checked: false };

  if (opId) {
    const seen = await prisma.shiftChange.findFirst({ where: { companyId, shiftId: shift.id, after: { path: ["opId"], equals: opId } }, select: { id: true } });
    if (seen) return { ok: true, duplicate: true, geo: noGeo };
  }

  const state: AttendanceState = {
    status: shift.status, startAt: shift.startAt, endAt: shift.endAt,
    clockInAt: shift.clockInAt, clockOutAt: shift.clockOutAt,
    breaks: shift.breaks.map((b) => ({ startAt: b.startAt, endAt: b.endAt, paid: b.paid })),
  };
  if (offline && alreadyApplied(op, at, state)) return { ok: true, duplicate: true, geo: noGeo };
  const decision = decideOp(op, at, state);
  if (!decision.ok) return { ok: false, status: 409, message: decision.message };

  // ---- Field operations: post orders must be acknowledged before a live clock-in
  // (an offline clock-in already happened on site; it is recorded, not refused).
  if (op === "clock-in" && !offline) {
    const gate = await postOrderGate(companyId, guardId, shift.site.id, shift.site.name);
    if (gate) return { ok: false, status: 409, message: gate.message, details: { code: POST_ORDERS_REQUIRED, siteId: shift.site.id, pending: gate.pending } };
  }

  if (op === "clock-in") {
    const open = await prisma.shift.findFirst({ where: { guardId, clockInAt: { not: null }, clockOutAt: null, id: { not: shift.id } }, select: { id: true } });
    if (open) return { ok: false, status: 409, message: "Clock out of your current shift first." };
  }

  // ---- geofence (clock-in and clock-out only)
  const isClock = op === "clock-in" || op === "clock-out";
  const fix = isValidFix(input.lat, input.lng) ? { lat: input.lat as number, lng: input.lng as number } : null;
  let geo: { distanceM: number | null; onSite: boolean | null; checked: boolean } = noGeo;
  let flagged = false;
  if (isClock && method !== "QR" && method !== "KIOSK") {
    const mode = await geofenceMode(companyId);
    const { latitude, longitude, geofenceM } = shift.site;
    if (latitude != null && longitude != null && fix) {
      const c = checkLocation({ siteLat: latitude, siteLng: longitude, radiusM: geofenceM, lat: fix.lat, lng: fix.lng, accuracyM: input.accuracy });
      geo = { distanceM: c.distanceM, onSite: c.onSite, checked: mode !== "off" };
      if (mode === "block" && !c.onSite && !offline) return { ok: false, status: 409, message: offSiteMessage(c.distanceM, shift.site.name, op) };
      flagged = mode !== "off" && !c.onSite;
    } else if (latitude != null && longitude != null && mode === "block" && !offline) {
      return {
        ok: false, status: 409,
        message: `We couldn't get your location, and ${shift.site.name} needs it to ${op === "clock-in" ? "clock in" : "clock out"}. Turn on location for this app and try again, or ask your supervisor.`,
      };
    }
  }

  const methodStored: ClockMethod = offline ? "OFFLINE" : method;
  try {
    await prisma.$transaction(async (tx) => {
      if (op === "clock-in") {
        const r = await tx.shift.updateMany({
          where: { id: shift.id, clockInAt: null },
          data: {
            clockInAt: at,
            workedStart: paidStart(at, shift.startAt),
            clockInMethod: methodStored,
            clockInDistanceM: geo.distanceM,
            ...(fix ? { clockInLat: fix.lat, clockInLng: fix.lng } : {}),
            ...(flagged ? { offSite: true } : {}),
            ...(offline ? { recordedOffline: true } : {}),
          },
        });
        if (r.count !== 1) throw new Conflict("You have already clocked in.");
      } else if (op === "clock-out") {
        await tx.shiftBreak.updateMany({ where: { shiftId: shift.id, endAt: null }, data: { endAt: at } });
        const breaks = await tx.shiftBreak.findMany({ where: { shiftId: shift.id } });
        const mins = recordedBreakMins(breaks, at);
        const r = await tx.shift.updateMany({
          where: { id: shift.id, clockInAt: { not: null }, clockOutAt: null },
          data: {
            clockOutAt: at,
            workedEnd: at,
            status: "WORKED",
            clockOutMethod: methodStored,
            clockOutDistanceM: geo.distanceM,
            ...(mins !== null ? { breakMins: mins } : {}),
            ...(fix ? { clockOutLat: fix.lat, clockOutLng: fix.lng } : {}),
            ...(flagged ? { offSite: true } : {}),
            ...(offline ? { recordedOffline: true } : {}),
          },
        });
        if (r.count !== 1) throw new Conflict("You are not clocked in to this shift.");
      } else if (op === "break-start") {
        const open = await tx.shiftBreak.count({ where: { shiftId: shift.id, endAt: null } });
        if (open) throw new Conflict("You're already on a break.");
        await tx.shiftBreak.create({ data: { companyId, shiftId: shift.id, startAt: at, source: offline ? "OFFLINE" : "APP" } });
        if (offline) await tx.shift.update({ where: { id: shift.id }, data: { recordedOffline: true } });
      } else {
        const r = await tx.shiftBreak.updateMany({ where: { shiftId: shift.id, endAt: null }, data: { endAt: at } });
        if (r.count !== 1) throw new Conflict("You're not on a break.");
        if (offline) await tx.shift.update({ where: { id: shift.id }, data: { recordedOffline: true } });
      }
    });
  } catch (e) {
    if (e instanceof Conflict) return { ok: false, status: 409, message: e.message };
    throw e;
  }

  const guard = await prisma.guard.findUnique({ where: { id: guardId }, select: { firstName: true, lastName: true } });
  const name = guard ? `${guard.firstName} ${guard.lastName}` : "Staff member";
  const how = offline ? ` (saved on their phone at ${fmtInTz(at, "HH:mm")}, sent later)` : method === "QR" ? " by QR code" : "";
  const where = geo.distanceM != null ? ` · ${formatDistance(geo.distanceM)} from site${flagged ? ", outside the geofence" : ""}` : "";
  await logChanges(companyId, `${name} (staff app)`, [{
    shiftId: shift.id, rosterId: shift.rosterId, action: LABEL[op].action,
    summary: `${name} ${LABEL[op].verb}${how}${where}`,
    after: { opId: opId ?? null, at: at.toISOString(), method: isClock ? methodStored : undefined, distanceM: geo.distanceM, offSite: flagged || undefined, offline: offline || undefined },
  }]);
  return { ok: true, geo };
}
