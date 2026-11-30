import { describe, expect, it } from "vitest";
import { checkLocation, formatDistance, haversineMetres, offSiteMessage, parseGeofenceMode } from "@/lib/attendance/geo";
import { qrCode, qrWindow, QR_WINDOW_MS, verifyQrCode, newToken, currentQrCode } from "@/lib/attendance/qr";
import {
  alreadyApplied, applyOp, checkDeviceTime, decideOp, planSync, recordedBreakMins,
  type AttendanceState, type OfflineOp,
} from "@/lib/attendance/rules";

// Crown Casino, Southbank and Flinders Street Station, Melbourne.
const CROWN = { lat: -37.8235, lng: 144.9580 };
const FLINDERS = { lat: -37.8183, lng: 144.9671 };

describe("haversineMetres", () => {
  it("is zero for the same point", () => {
    expect(haversineMetres(CROWN.lat, CROWN.lng, CROWN.lat, CROWN.lng)).toBe(0);
  });
  it("matches a known distance (~970 m Crown to Flinders St)", () => {
    const d = haversineMetres(CROWN.lat, CROWN.lng, FLINDERS.lat, FLINDERS.lng);
    expect(d).toBeGreaterThan(930);
    expect(d).toBeLessThan(1010);
  });
  it("Melbourne to Sydney is about 714 km", () => {
    const d = haversineMetres(-37.8136, 144.9631, -33.8688, 151.2093);
    expect(Math.round(d / 1000)).toBeGreaterThan(705);
    expect(Math.round(d / 1000)).toBeLessThan(720);
  });
  it("is symmetric", () => {
    expect(haversineMetres(1, 2, 3, 4)).toBeCloseTo(haversineMetres(3, 4, 1, 2), 6);
  });
});

describe("checkLocation", () => {
  const site = { siteLat: CROWN.lat, siteLng: CROWN.lng, radiusM: 200 };
  it("on site at the site", () => {
    const r = checkLocation({ ...site, lat: CROWN.lat, lng: CROWN.lng, accuracyM: 10 });
    expect(r).toMatchObject({ distanceM: 0, onSite: true });
  });
  it("far away is off site", () => {
    const r = checkLocation({ ...site, lat: FLINDERS.lat, lng: FLINDERS.lng, accuracyM: 20 });
    expect(r.onSite).toBe(false);
    expect(r.distanceM).toBeGreaterThan(900);
  });
  it("counts accuracy in the guard's favour, capped at 100 m", () => {
    // ~250 m north of the site
    const lat = CROWN.lat + 250 / 111_320;
    expect(checkLocation({ ...site, lat, lng: CROWN.lng, accuracyM: 0 }).onSite).toBe(false);
    expect(checkLocation({ ...site, lat, lng: CROWN.lng, accuracyM: 60 }).onSite).toBe(true);
    const far = CROWN.lat + 320 / 111_320;
    expect(checkLocation({ ...site, lat: far, lng: CROWN.lng, accuracyM: 5000 }).onSite).toBe(false);
    expect(checkLocation({ ...site, lat: far, lng: CROWN.lng, accuracyM: 5000 }).allowedM).toBe(300);
  });
  it("ignores junk accuracy", () => {
    expect(checkLocation({ ...site, lat: CROWN.lat, lng: CROWN.lng, accuracyM: Number.NaN }).allowedM).toBe(200);
    expect(checkLocation({ ...site, lat: CROWN.lat, lng: CROWN.lng, accuracyM: -5 }).allowedM).toBe(200);
  });
});

describe("geofence helpers", () => {
  it("formats distances", () => {
    expect(formatDistance(42)).toBe("40 m");
    expect(formatDistance(1234)).toBe("1.2 km");
    expect(formatDistance(15_400)).toBe("15 km");
  });
  it("builds the refusal message", () => {
    expect(offSiteMessage(1234, "Crown Casino", "clock-in")).toBe("You're 1.2 km from Crown Casino. Clock in when you're on site, or ask your supervisor.");
  });
  it("defaults the mode to flag", () => {
    expect(parseGeofenceMode(undefined)).toBe("flag");
    expect(parseGeofenceMode("nonsense")).toBe("flag");
    expect(parseGeofenceMode("block")).toBe("block");
    expect(parseGeofenceMode("off")).toBe("off");
  });
});

describe("rotating QR codes", () => {
  const secret = "s3cret-for-tests";
  const t0 = Date.UTC(2026, 10, 30, 1, 0, 30); // mid-window
  it("produces 10 url-safe characters, stable within a window", () => {
    const c = qrCode(secret, "site1", qrWindow(t0));
    expect(c).toMatch(/^[A-Za-z0-9_-]{10}$/);
    expect(currentQrCode(secret, "site1", t0 + 20_000).code).toBe(c);
  });
  it("changes each window and per site", () => {
    expect(qrCode(secret, "site1", 100)).not.toBe(qrCode(secret, "site1", 101));
    expect(qrCode(secret, "site1", 100)).not.toBe(qrCode(secret, "site2", 100));
  });
  it("accepts the current and previous window", () => {
    const c = currentQrCode(secret, "site1", t0).code;
    expect(verifyQrCode(secret, "site1", c, t0)).toBe(true);
    expect(verifyQrCode(secret, "site1", c, t0 + QR_WINDOW_MS)).toBe(true);
  });
  it("refuses an expired code (two windows on)", () => {
    const c = currentQrCode(secret, "site1", t0).code;
    expect(verifyQrCode(secret, "site1", c, t0 + 2 * QR_WINDOW_MS)).toBe(false);
  });
  it("refuses a code from the future window", () => {
    const c = qrCode(secret, "site1", qrWindow(t0) + 1);
    expect(verifyQrCode(secret, "site1", c, t0)).toBe(false);
  });
  it("refuses the wrong secret, the wrong site and junk", () => {
    const c = currentQrCode(secret, "site1", t0).code;
    expect(verifyQrCode("other-secret", "site1", c, t0)).toBe(false);
    expect(verifyQrCode(secret, "site2", c, t0)).toBe(false);
    expect(verifyQrCode(secret, "site1", "short", t0)).toBe(false);
    expect(verifyQrCode(secret, "site1", "!!!!!!!!!!", t0)).toBe(false);
  });
  it("makes long random tokens", () => {
    const a = newToken();
    expect(a).toMatch(/^[A-Za-z0-9_-]{32}$/);
    expect(newToken()).not.toBe(a);
  });
});

const H = 3_600_000;
const START = new Date("2026-11-30T08:00:00Z");
const base = (over: Partial<AttendanceState> = {}): AttendanceState => ({
  status: "CONFIRMED", startAt: START, endAt: new Date(START.getTime() + 8 * H), clockInAt: null, clockOutAt: null, breaks: [], ...over,
});
const at = (h: number) => new Date(START.getTime() + h * H);

describe("decideOp", () => {
  it("clock-in window: from 30 minutes before until the end", () => {
    expect(decideOp("clock-in", at(-0.6), base()).ok).toBe(false);
    expect(decideOp("clock-in", at(-0.5), base()).ok).toBe(true);
    expect(decideOp("clock-in", at(7.9), base()).ok).toBe(true);
    expect(decideOp("clock-in", at(8), base()).ok).toBe(false);
  });
  it("needs a confirmed shift and no earlier clock-in", () => {
    expect(decideOp("clock-in", at(0), base({ status: "PENDING" }))).toEqual({ ok: false, message: "Confirm this shift before clocking in." });
    expect(decideOp("clock-in", at(0), base({ clockInAt: at(0) }))).toEqual({ ok: false, message: "You have already clocked in." });
  });
  it("clock-out: only when on shift, until 6 hours after the end, not before clock-in", () => {
    const on = base({ clockInAt: at(0) });
    expect(decideOp("clock-out", at(4), base()).ok).toBe(false);
    expect(decideOp("clock-out", at(14), on).ok).toBe(true);
    expect(decideOp("clock-out", at(14.1), on).ok).toBe(false);
    expect(decideOp("clock-out", at(-0.1), on).ok).toBe(false);
  });
  it("breaks: one open at a time", () => {
    let s = base({ clockInAt: at(0) });
    expect(decideOp("break-end", at(1), s).ok).toBe(false);
    s = applyOp("break-start", at(2), s);
    expect(decideOp("break-start", at(2.2), s)).toEqual({ ok: false, message: "You're already on a break." });
    expect(decideOp("break-end", at(1.9), s).ok).toBe(false);
    s = applyOp("break-end", at(2.5), s);
    expect(decideOp("break-start", at(2.4), s).ok).toBe(false); // overlaps
    expect(decideOp("break-start", at(3), s).ok).toBe(true);
  });
  it("clock-out closes an open break and counts it", () => {
    let s = base({ clockInAt: at(0) });
    s = applyOp("break-start", at(2), s);
    s = applyOp("break-end", at(2.5), s);
    s = applyOp("break-start", at(5), s);
    s = applyOp("clock-out", at(5.25), s);
    expect(s.status).toBe("WORKED");
    expect(s.breaks.every((b) => b.endAt)).toBe(true);
    expect(recordedBreakMins(s.breaks)).toBe(45);
  });
});

describe("recordedBreakMins", () => {
  it("null when nothing was recorded (keep the rostered break)", () => {
    expect(recordedBreakMins([])).toBeNull();
  });
  it("ignores paid breaks and rounds", () => {
    expect(recordedBreakMins([
      { startAt: at(1), endAt: new Date(at(1).getTime() + 10.6 * 60_000) },
      { startAt: at(3), endAt: at(3.5), paid: true },
    ])).toBe(11);
  });
});

describe("offline sync rules", () => {
  const now = new Date("2026-11-30T20:00:00Z");
  it("accepts device times up to 12 hours old and 2 minutes ahead", () => {
    expect(checkDeviceTime(new Date(now.getTime() - 12 * H + 1000), now).ok).toBe(true);
    expect(checkDeviceTime(new Date(now.getTime() - 12 * H - 1000), now).ok).toBe(false);
    expect(checkDeviceTime(new Date(now.getTime() + 119_000), now).ok).toBe(true);
    expect(checkDeviceTime(new Date(now.getTime() + 121_000), now).ok).toBe(false);
    expect(checkDeviceTime("not a date", now).ok).toBe(false);
  });

  const op = (id: string, kind: OfflineOp["op"], iso: string): OfflineOp => ({ id, op: kind, shiftId: "s1", at: iso });
  it("orders by time, drops repeated ids and stale times", () => {
    const plan = planSync([
      op("c", "clock-out", "2026-11-30T19:00:00Z"),
      op("a", "clock-in", "2026-11-30T12:00:00Z"),
      op("b", "break-start", "2026-11-30T15:00:00Z"),
      op("a", "clock-in", "2026-11-30T12:00:00Z"),
      op("old", "clock-in", "2026-11-30T01:00:00Z"),
      op("future", "clock-out", "2026-11-30T21:00:00Z"),
    ], now);
    expect(plan.apply.map((p) => p.op.id)).toEqual(["a", "b", "c"]);
    expect(plan.duplicates).toEqual(["a"]);
    expect(plan.rejected.map((r) => r.id).sort()).toEqual(["future", "old"]);
  });
  it("breaks ties in shift order", () => {
    const t = "2026-11-30T19:00:00Z";
    const plan = planSync([op("x", "clock-out", t), op("y", "break-end", t)], now);
    expect(plan.apply.map((p) => p.op.op)).toEqual(["break-end", "clock-out"]);
  });
  it("a replayed batch is recognised as already applied", () => {
    const s0 = base({ startAt: new Date("2026-11-30T11:00:00Z"), endAt: new Date("2026-11-30T19:00:00Z") });
    const batch = [op("a", "clock-in", "2026-11-30T11:05:00Z"), op("b", "break-start", "2026-11-30T14:00:00Z"), op("c", "break-end", "2026-11-30T14:30:00Z"), op("d", "clock-out", "2026-11-30T19:10:00Z")];
    let s = s0;
    for (const p of planSync(batch, now).apply) {
      expect(alreadyApplied(p.op.op, p.at, s)).toBe(false);
      expect(decideOp(p.op.op, p.at, s).ok).toBe(true);
      s = applyOp(p.op.op, p.at, s);
    }
    // Same batch again: every op is already there, none is allowed to apply twice.
    for (const p of planSync(batch, now).apply) {
      expect(alreadyApplied(p.op.op, p.at, s)).toBe(true);
    }
    expect(decideOp("clock-in", new Date("2026-11-30T11:05:00Z"), s).ok).toBe(false);
    expect(recordedBreakMins(s.breaks)).toBe(30);
  });
});
