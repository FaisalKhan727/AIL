"use client";
import * as React from "react";
import { fmtInTz } from "@/lib/date";
import { api } from "@/lib/fetcher";
import { applyOp, decideOp, openBreak, type AttendanceOp, type AttendanceState } from "@/lib/attendance/rules";
import { enqueue, isNetworkError, type QueuedOp } from "@/lib/attendance/offline-queue";

export interface GuardBreak { id: string; startAt: string; endAt: string | null; paid: boolean }

export interface GuardShift {
  id: string;
  startAt: string;
  endAt: string;
  status: string;
  role: string | null;
  notes: string | null;
  site: { id: string; name: string; address: string; contactName: string | null; contactPhone: string | null };
  siteChecksLocation: boolean;
  siteHasQr: boolean;
  clockInAt: string | null;
  clockOutAt: string | null;
  clockInMethod: string | null;
  clockOutMethod: string | null;
  offSite: boolean;
  recordedOffline: boolean;
  workedStart: string | null;
  workedEnd: string | null;
  breakMins: number;
  breaks: GuardBreak[];
  onShift: boolean;
  onBreak: boolean;
  canRespond: boolean;
  canClockIn: boolean;
  canClockOut: boolean;
  canStartBreak: boolean;
  canEndBreak: boolean;
  adjustment: { id: string; status: string; createdAt: string; decisionNote: string | null } | null;
  canRequestAdjustment: boolean;
  /** Set on the phone when actions for this shift are waiting to be sent. */
  pendingOps?: QueuedOp[];
}

export function shiftWhen(s: Pick<GuardShift, "startAt" | "endAt">): { day: string; time: string } {
  return { day: fmtInTz(s.startAt, "EEE d MMM"), time: `${fmtInTz(s.startAt, "HH:mm")} – ${fmtInTz(s.endAt, "HH:mm")}` };
}

export function hoursBetween(a: string, b: string): string {
  const h = (new Date(b).getTime() - new Date(a).getTime()) / 3_600_000;
  return `${Math.round(h * 100) / 100} h`;
}

/** h:mm:ss since `from`, re-rendered every second. */
export function useElapsed(from: string | null): string {
  const [now, setNow] = React.useState(() => Date.now());
  React.useEffect(() => {
    if (!from) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [from]);
  if (!from) return "";
  const s = Math.max(0, Math.floor((now - new Date(from).getTime()) / 1000));
  const p = (n: number) => String(n).padStart(2, "0");
  return `${Math.floor(s / 3600)}:${p(Math.floor((s % 3600) / 60))}:${p(s % 60)}`;
}

export interface Fix { lat: number; lng: number; accuracy: number | null }

/**
 * One location fix, taken only when the guard presses clock in or clock out.
 * Resolves to null if denied, unavailable or slow. Nothing watches the
 * position in the background.
 */
export function getPosition(): Promise<Fix | null> {
  return new Promise((resolve) => {
    if (typeof navigator === "undefined" || !navigator.geolocation) return resolve(null);
    const timer = setTimeout(() => resolve(null), 7000);
    navigator.geolocation.getCurrentPosition(
      (pos) => { clearTimeout(timer); resolve({ lat: pos.coords.latitude, lng: pos.coords.longitude, accuracy: Number.isFinite(pos.coords.accuracy) ? pos.coords.accuracy : null }); },
      () => { clearTimeout(timer); resolve(null); },
      { enableHighAccuracy: true, timeout: 6500, maximumAge: 30_000 },
    );
  });
}

export type ShiftAction = "confirm" | "decline" | AttendanceOp;

export interface ShiftActionResult {
  shift: GuardShift | null;
  located: boolean;
  /** Saved on the phone to send later. */
  queued: boolean;
  geo?: { distanceM: number | null; onSite: boolean | null; checked: boolean };
}

export async function shiftAction(id: string, action: ShiftAction, opts: { reason?: string; siteName?: string } = {}): Promise<ShiftActionResult> {
  const isClock = action === "clock-in" || action === "clock-out";
  const isAttendance = isClock || action === "break-start" || action === "break-end";
  const pos = isClock ? await getPosition() : null;
  const queue = () => {
    enqueue({ op: action as AttendanceOp, shiftId: id, lat: pos?.lat ?? null, lng: pos?.lng ?? null, accuracy: pos?.accuracy ?? null, siteName: opts.siteName });
    return { shift: null, located: Boolean(pos), queued: true };
  };
  if (isAttendance && typeof navigator !== "undefined" && navigator.onLine === false) return queue();
  try {
    const res = await api<GuardShift & { geo?: ShiftActionResult["geo"] }>(`/api/m/shifts/${id}`, {
      method: "POST",
      body: JSON.stringify({ action, reason: opts.reason, ...(pos ? { lat: pos.lat, lng: pos.lng, ...(pos.accuracy != null ? { accuracy: pos.accuracy } : {}) } : {}) }),
    });
    return { shift: res, located: Boolean(pos), queued: false, geo: res.geo };
  } catch (e) {
    if (isAttendance && isNetworkError(e)) return queue();
    throw e;
  }
}

/**
 * The shift as it will be once this phone's queued actions are sent, so the
 * screen reflects a clock-out pressed in a basement car park.
 */
export function withPending(s: GuardShift, queue: QueuedOp[], now: Date = new Date()): GuardShift {
  const mine = queue.filter((q) => q.shiftId === s.id).sort((a, b) => a.at.localeCompare(b.at));
  if (!mine.length) return s;
  let st: AttendanceState = {
    status: s.status, startAt: new Date(s.startAt), endAt: new Date(s.endAt),
    clockInAt: s.clockInAt ? new Date(s.clockInAt) : null, clockOutAt: s.clockOutAt ? new Date(s.clockOutAt) : null,
    breaks: s.breaks.map((b) => ({ startAt: new Date(b.startAt), endAt: b.endAt ? new Date(b.endAt) : null, paid: b.paid })),
  };
  for (const q of mine) {
    const at = new Date(q.at);
    if (decideOp(q.op, at, st).ok) st = applyOp(q.op, at, st);
  }
  const onShift = Boolean(st.clockInAt && !st.clockOutAt);
  const ok = (op: AttendanceOp) => decideOp(op, now, st).ok;
  return {
    ...s,
    clockInAt: st.clockInAt?.toISOString() ?? null,
    clockOutAt: st.clockOutAt?.toISOString() ?? null,
    breaks: st.breaks.map((b, i) => ({ id: s.breaks[i]?.id ?? `pending-${i}`, startAt: b.startAt.toISOString(), endAt: b.endAt?.toISOString() ?? null, paid: Boolean(b.paid) })),
    onShift,
    onBreak: onShift && Boolean(openBreak(st)),
    canClockIn: ok("clock-in"),
    canClockOut: ok("clock-out"),
    canStartBreak: ok("break-start"),
    canEndBreak: ok("break-end"),
    pendingOps: mine,
  };
}

/** Minutes of break recorded so far (open break counted to now). */
export function breakMinutes(breaks: GuardBreak[], now: number = Date.now()): number {
  let ms = 0;
  for (const b of breaks) if (!b.paid) ms += Math.max(0, (b.endAt ? new Date(b.endAt).getTime() : now) - new Date(b.startAt).getTime());
  return Math.round(ms / 60_000);
}

export function methodLabel(m: string | null): string | null {
  switch (m) {
    case "GPS": return "app";
    case "QR": return "QR code";
    case "KIOSK": return "kiosk";
    case "OFFLINE": return "saved offline";
    case "ADMIN": return "office";
    default: return null;
  }
}
