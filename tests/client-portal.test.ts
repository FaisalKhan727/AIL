import { describe, expect, it } from "vitest";
import {
  clientShiftStatus, coverageBySite, dayKeys, deliveredHours, guardLabel, hoursByDay, responseMinutes, rosteredHours, shiftActual, spanHours, summariseBySite,
  type AttendanceShift,
} from "../lib/client-portal";

const d = (iso: string) => new Date(iso);
const TZ = "Australia/Melbourne";

const base: AttendanceShift = {
  startAt: d("2026-11-02T08:00:00+11:00"),
  endAt: d("2026-11-02T16:00:00+11:00"),
  breakMins: 30,
  status: "CONFIRMED",
  tsStatus: "PENDING",
  clockInAt: null,
  clockOutAt: null,
  workedStart: null,
  workedEnd: null,
};

describe("shiftActual", () => {
  it("prefers the approved timesheet's worked times", () => {
    const s = { ...base, tsStatus: "APPROVED", status: "WORKED", clockInAt: d("2026-11-02T08:10:00+11:00"), clockOutAt: d("2026-11-02T15:50:00+11:00"), workedStart: d("2026-11-02T08:05:00+11:00"), workedEnd: d("2026-11-02T16:00:00+11:00") };
    expect(shiftActual(s)).toEqual({ start: s.workedStart, end: s.workedEnd, source: "TIMESHEET" });
  });
  it("falls back to rostered times on an approved timesheet without worked times, like payroll", () => {
    expect(shiftActual({ ...base, tsStatus: "APPROVED" })).toEqual({ start: base.startAt, end: base.endAt, source: "TIMESHEET" });
  });
  it("uses the clock times before approval", () => {
    const s = { ...base, clockInAt: d("2026-11-02T08:12:00+11:00"), clockOutAt: d("2026-11-02T15:30:00+11:00"), workedStart: d("2026-11-02T08:12:00+11:00") };
    expect(shiftActual(s)).toEqual({ start: s.clockInAt, end: s.clockOutAt, source: "CLOCK" });
  });
  it("has nothing without a clock-in or timesheet", () => {
    expect(shiftActual(base).source).toBe("NONE");
  });
});

describe("hours", () => {
  it("subtracts the unpaid break and never goes negative", () => {
    expect(spanHours(base.startAt, base.endAt, 30)).toBe(7.5);
    expect(spanHours(base.startAt, d("2026-11-02T08:10:00+11:00"), 30)).toBe(0);
  });
  it("rostered hours", () => {
    expect(rosteredHours(base)).toBe(7.5);
  });
  it("delivered hours from clock times, an approved timesheet, a no-show and an open clock-in", () => {
    expect(deliveredHours({ ...base, clockInAt: d("2026-11-02T08:15:00+11:00"), clockOutAt: d("2026-11-02T16:00:00+11:00") })).toBe(7.25);
    expect(deliveredHours({ ...base, tsStatus: "APPROVED", status: "WORKED" })).toBe(7.5);
    expect(deliveredHours({ ...base, status: "NO_SHOW", clockInAt: d("2026-11-02T08:15:00+11:00"), clockOutAt: d("2026-11-02T16:00:00+11:00") })).toBe(0);
    expect(deliveredHours({ ...base, clockInAt: d("2026-11-02T08:00:00+11:00") })).toBe(0);
    expect(deliveredHours({ ...base, status: "CANCELLED", tsStatus: "APPROVED" })).toBe(0);
  });
});

describe("summariseBySite", () => {
  it("totals rostered vs delivered per location, biggest shortfall first", () => {
    const out = summariseBySite([
      { siteId: "a", siteName: "Alpha", rostered: 8, delivered: 8 },
      { siteId: "a", siteName: "Alpha", rostered: 8, delivered: 7.5 },
      { siteId: "b", siteName: "Bravo", rostered: 10, delivered: 0 },
      { siteId: "c", siteName: "Charlie", rostered: 0, delivered: 0 },
    ]);
    expect(out.map((s) => s.siteId)).toEqual(["b", "a", "c"]);
    expect(out[1]).toEqual({ siteId: "a", siteName: "Alpha", shifts: 2, rostered: 16, delivered: 15.5, variance: -0.5, pct: 96.9 });
    expect(out[0].pct).toBe(0);
    expect(out[2].pct).toBeNull();
  });
});

describe("coverageBySite", () => {
  const now = d("2026-11-02T10:00:00+11:00");
  it("counts rostered now, on duty now and today's shifts, skipping cancelled ones", () => {
    const shifts = [
      { siteId: "a", guardId: "g1", startAt: d("2026-11-02T08:00:00+11:00"), endAt: d("2026-11-02T16:00:00+11:00"), status: "CONFIRMED", clockInAt: d("2026-11-02T07:58:00+11:00"), clockOutAt: null },
      { siteId: "a", guardId: "g2", startAt: d("2026-11-02T09:00:00+11:00"), endAt: d("2026-11-02T17:00:00+11:00"), status: "CONFIRMED", clockInAt: null, clockOutAt: null },
      { siteId: "a", guardId: null, startAt: d("2026-11-02T09:30:00+11:00"), endAt: d("2026-11-02T12:00:00+11:00"), status: "PENDING", clockInAt: null, clockOutAt: null },
      { siteId: "a", guardId: "g3", startAt: d("2026-11-02T18:00:00+11:00"), endAt: d("2026-11-03T02:00:00+11:00"), status: "PENDING", clockInAt: null, clockOutAt: null },
      { siteId: "a", guardId: "g4", startAt: d("2026-11-02T08:00:00+11:00"), endAt: d("2026-11-02T16:00:00+11:00"), status: "CANCELLED", clockInAt: null, clockOutAt: null },
      { siteId: "b", guardId: "g5", startAt: d("2026-11-01T22:00:00+11:00"), endAt: d("2026-11-02T06:00:00+11:00"), status: "WORKED", clockInAt: d("2026-11-01T22:00:00+11:00"), clockOutAt: d("2026-11-02T06:00:00+11:00") },
    ];
    const c = coverageBySite(shifts, now, "2026-11-02", TZ);
    expect(c.get("a")).toEqual({ rosteredToday: 4, rosteredNow: 3, onDuty: 1, unfilledNow: 1 });
    // Started yesterday and finished before now: not today's, not now.
    expect(c.get("b")).toEqual({ rosteredToday: 0, rosteredNow: 0, onDuty: 0, unfilledNow: 0 });
  });
});

describe("hoursByDay and dayKeys", () => {
  it("buckets rostered hours by local start day", () => {
    const days = dayKeys(d("2026-11-02T01:00:00+11:00"), 3, TZ);
    expect(days).toEqual(["2026-11-02", "2026-11-03", "2026-11-04"]);
    const m = hoursByDay([
      { siteId: "a", status: "PENDING", startAt: d("2026-11-02T22:00:00+11:00"), endAt: d("2026-11-03T06:00:00+11:00"), breakMins: 0 },
      { siteId: "a", status: "PENDING", startAt: d("2026-11-04T08:00:00+11:00"), endAt: d("2026-11-04T12:00:00+11:00"), breakMins: 0 },
      { siteId: "a", status: "CANCELLED", startAt: d("2026-11-03T08:00:00+11:00"), endAt: d("2026-11-03T12:00:00+11:00"), breakMins: 0 },
      { siteId: "a", status: "PENDING", startAt: d("2026-11-09T08:00:00+11:00"), endAt: d("2026-11-09T12:00:00+11:00"), breakMins: 0 },
    ], days, TZ);
    expect(m.get("a")).toEqual([8, 0, 4]);
  });
  it("never skips or repeats a day across a daylight saving change", () => {
    expect(dayKeys(d("2026-10-03T12:00:00+10:00"), 3, TZ)).toEqual(["2026-10-03", "2026-10-04", "2026-10-05"]);
    expect(dayKeys(d("2027-04-03T12:00:00+11:00"), 3, TZ)).toEqual(["2027-04-03", "2027-04-04", "2027-04-05"]);
  });
});

describe("what a client is told", () => {
  const now = d("2026-11-02T10:00:00+11:00");
  const s = { guardId: "g", status: "PENDING", startAt: d("2026-11-03T08:00:00+11:00"), endAt: d("2026-11-03T16:00:00+11:00"), clockInAt: null, clockOutAt: null };
  it("shift status", () => {
    expect(clientShiftStatus({ ...s, guardId: null }, now)).toBe("To be assigned");
    expect(clientShiftStatus(s, now)).toBe("Rostered");
    expect(clientShiftStatus({ ...s, status: "CONFIRMED" }, now)).toBe("Confirmed");
    expect(clientShiftStatus({ ...s, startAt: d("2026-11-02T08:00:00+11:00"), endAt: d("2026-11-02T16:00:00+11:00"), clockInAt: d("2026-11-02T08:00:00+11:00") }, now)).toBe("On duty");
    expect(clientShiftStatus({ ...s, status: "WORKED" }, now)).toBe("Completed");
    expect(clientShiftStatus({ ...s, status: "NO_SHOW" }, now)).toBe("Not worked");
  });
  it("guard names only when allowed", () => {
    expect(guardLabel(false, { firstName: "Sam", lastName: "Lee" })).toBe("Guard");
    expect(guardLabel(true, { firstName: "Sam", lastName: "Lee" })).toBe("Sam Lee");
    expect(guardLabel(true, null)).toBeNull();
  });
  it("alarm response minutes", () => {
    expect(responseMinutes({ triggeredAt: d("2026-11-02T10:00:00Z"), onSceneAt: d("2026-11-02T10:12:29Z") })).toBe(12);
    expect(responseMinutes({ triggeredAt: d("2026-11-02T10:00:00Z"), onSceneAt: null })).toBeNull();
  });
});
