import { describe, expect, it } from "vitest";
import { fromZonedTime } from "date-fns-tz";
import {
  alarmSummary, countBy, deliveredHours, guardingSummary, patrolSummary, resolvePeriod, responseMins, startState, summarise,
  type ReportShift,
} from "@/lib/service-reports";

const TZ = "Australia/Melbourne";
const at = (local: string) => fromZonedTime(local, TZ);
const now = at("2026-11-30T12:00:00");

let n = 0;
function shift(p: Partial<ReportShift> & { startAt: Date; endAt: Date }): ReportShift {
  return { id: `s${++n}`, siteId: "A", guardId: "g1", status: "CONFIRMED", clockInAt: null, clockOutAt: null, workedStart: null, workedEnd: null, ...p };
}

describe("resolvePeriod", () => {
  it("finds the Monday-Sunday week and the calendar month", () => {
    expect(resolvePeriod({ period: "week", date: "2026-11-26" })).toEqual({ from: "2026-11-23", to: "2026-11-29" });
    expect(resolvePeriod({ period: "week", date: "2026-11-29" })).toEqual({ from: "2026-11-23", to: "2026-11-29" });
    expect(resolvePeriod({ period: "month", date: "2026-02-10" })).toEqual({ from: "2026-02-01", to: "2026-02-28" });
    expect(resolvePeriod({ period: "month", date: "2028-02-10" })).toEqual({ from: "2028-02-01", to: "2028-02-29" });
  });
  it("accepts a custom range and refuses bad ones", () => {
    expect(resolvePeriod({ from: "2026-11-01", to: "2026-11-15" })).toEqual({ from: "2026-11-01", to: "2026-11-15" });
    expect(resolvePeriod({ from: "2026-11-15", to: "2026-11-01" })).toBeNull();
    expect(resolvePeriod({ from: "2025-01-01", to: "2026-11-01" })).toBeNull();
    expect(resolvePeriod({ from: "nope", to: "2026-11-01" })).toBeNull();
    expect(resolvePeriod({ period: "week", date: null })).toBeNull();
  });
});

describe("delivered vs rostered", () => {
  it("uses clock-in to clock-out, corrected times first, and nothing for no-shows", () => {
    const base = { startAt: at("2026-11-20T08:00:00"), endAt: at("2026-11-20T16:00:00") };
    expect(deliveredHours(shift({ ...base, clockInAt: at("2026-11-20T08:15:00"), clockOutAt: at("2026-11-20T15:45:00") }), now)).toBe(7.5);
    expect(deliveredHours(shift({ ...base, clockInAt: at("2026-11-20T08:15:00"), clockOutAt: at("2026-11-20T15:45:00"), workedStart: at("2026-11-20T08:00:00"), workedEnd: at("2026-11-20T16:00:00") }), now)).toBe(8);
    expect(deliveredHours(shift({ ...base, status: "WORKED" }), now)).toBe(8);
    expect(deliveredHours(shift({ ...base, status: "NO_SHOW" }), now)).toBe(0);
    expect(deliveredHours(shift({ ...base }), now)).toBe(0);
    expect(deliveredHours(shift({ ...base, guardId: null }), now)).toBe(0);
  });
  it("a shift still running counts up to now, never past its end", () => {
    const s = shift({ startAt: at("2026-11-30T08:00:00"), endAt: at("2026-11-30T16:00:00"), clockInAt: at("2026-11-30T08:00:00") });
    expect(deliveredHours(s, now)).toBe(4);
    expect(deliveredHours(s, at("2026-11-30T20:00:00"))).toBe(8);
  });
});

describe("on-time starts", () => {
  const base = { startAt: at("2026-11-20T08:00:00"), endAt: at("2026-11-20T16:00:00") };
  it("counts a clock-in within the grace minutes as on time", () => {
    expect(startState(shift({ ...base, clockInAt: at("2026-11-20T08:10:00") }), 10, now)).toBe("on_time");
    expect(startState(shift({ ...base, clockInAt: at("2026-11-20T07:50:00") }), 10, now)).toBe("on_time");
    expect(startState(shift({ ...base, clockInAt: at("2026-11-20T08:10:01") }), 10, now)).toBe("late");
    expect(startState(shift({ ...base, clockInAt: at("2026-11-20T08:04:00") }), 0, now)).toBe("late");
  });
  it("sorts out the starts that can't be measured", () => {
    expect(startState(shift({ ...base }), 10, now)).toBe("no_clock_in");
    expect(startState(shift({ ...base, status: "WORKED" }), 10, now)).toBe("not_measured");
    expect(startState(shift({ ...base, guardId: null }), 10, now)).toBe("unfilled");
    expect(startState(shift({ startAt: at("2026-12-01T08:00:00"), endAt: at("2026-12-01T16:00:00") }), 10, now)).toBe("not_started");
  });
});

describe("guardingSummary", () => {
  const sites = [{ id: "A", name: "Alpha" }, { id: "B", name: "Bravo" }];
  const shifts: ReportShift[] = [
    // Alpha: 8h rostered, clocked 08:05-16:00 (on time) → 7.917h
    shift({ startAt: at("2026-11-16T08:00:00"), endAt: at("2026-11-16T16:00:00"), clockInAt: at("2026-11-16T08:05:00"), clockOutAt: at("2026-11-16T16:00:00"), status: "WORKED" }),
    // Alpha: late 20 min, 8h rostered, 7h40 delivered
    shift({ startAt: at("2026-11-17T08:00:00"), endAt: at("2026-11-17T16:00:00"), clockInAt: at("2026-11-17T08:20:00"), clockOutAt: at("2026-11-17T16:00:00"), status: "WORKED" }),
    // Bravo: no-show, 6h rostered
    shift({ siteId: "B", startAt: at("2026-11-24T18:00:00"), endAt: at("2026-11-25T00:00:00"), status: "NO_SHOW" }),
    // Bravo: unfilled open shift, 4h
    shift({ siteId: "B", guardId: null, startAt: at("2026-11-25T08:00:00"), endAt: at("2026-11-25T12:00:00") }),
    // Cancelled: ignored
    shift({ siteId: "B", status: "CANCELLED", startAt: at("2026-11-26T08:00:00"), endAt: at("2026-11-26T20:00:00") }),
  ];
  const g = guardingSummary(shifts, sites, { graceMins: 10, now, tz: TZ, from: "2026-11-16", to: "2026-11-29" });

  it("adds up rostered and delivered hours per location", () => {
    expect(g.shifts).toBe(4);
    expect(g.rosteredHours).toBe(26);
    expect(g.deliveredHours).toBe(15.58);
    expect(g.bySite.map((s) => [s.name, s.rosteredHours, s.deliveredHours])).toEqual([["Alpha", 16, 15.58], ["Bravo", 10, 0]]);
    expect(g.deliveredPct).toBe(59.9);
  });
  it("works out the on-time rate over measured starts", () => {
    expect(g).toMatchObject({ onTime: 1, late: 1, noClockIn: 1, starts: 3, onTimePct: 33.3, unfilled: 1, noShows: 1 });
  });
  it("buckets by local week of the shift start", () => {
    expect(g.byWeek).toEqual([
      { week: "2026-11-16", rosteredHours: 16, deliveredHours: 15.58 },
      { week: "2026-11-23", rosteredHours: 10, deliveredHours: 0 },
    ]);
  });
  it("a shift starting late Sunday night local (Sunday UTC morning) falls in that local week", () => {
    // 23:30 Sunday 22 Nov in Melbourne is 12:30 UTC Sunday; 00:30 Monday 23 Nov local is 13:30 UTC Sunday.
    const sun = shift({ startAt: at("2026-11-22T23:30:00"), endAt: at("2026-11-23T07:30:00"), status: "WORKED" });
    const mon = shift({ startAt: at("2026-11-23T00:30:00"), endAt: at("2026-11-23T08:30:00"), status: "WORKED" });
    expect(sun.startAt.toISOString().slice(0, 10)).toBe(mon.startAt.toISOString().slice(0, 10));
    const r = guardingSummary([sun, mon], sites, { graceMins: 10, now, tz: TZ, from: "2026-11-16", to: "2026-11-29" });
    expect(r.byWeek).toEqual([{ week: "2026-11-16", rosteredHours: 8, deliveredHours: 8 }, { week: "2026-11-23", rosteredHours: 8, deliveredHours: 8 }]);
  });
});

describe("alarm SLA", () => {
  const t = at("2026-11-20T02:00:00");
  const alarm = (id: string, mins: number | null, verification = "GUARD_CONFIRMED") => ({
    id, ref: 1, siteId: "A", type: "Motion Detection", priority: "HIGH", triggeredAt: t, onSceneAt: mins === null ? null : new Date(t.getTime() + mins * 60_000), resolvedAt: null, verification, outcome: null,
  });
  it("measures trigger to on scene against the client's minutes", () => {
    expect(responseMins(alarm("a", 12))).toBe(12);
    const s = alarmSummary([alarm("a", 12), alarm("b", 15), alarm("c", 22), alarm("d", null, "FALSE_ALARM")], 15);
    expect(s).toMatchObject({ total: 4, attended: 3, notAttended: 1, withinSla: 2, withinSlaPct: 66.7, avgMins: 16.3, medianMins: 15, falseAlarms: 1, slaMins: 15 });
  });
  it("has no rate when nothing was attended", () => {
    expect(alarmSummary([], 15)).toMatchObject({ total: 0, withinSlaPct: null, avgMins: null, medianMins: null });
  });
});

describe("patrol completion", () => {
  it("compares scanned checkpoints with the target", () => {
    const s = patrolSummary([{ id: "1", status: "COMPLETED", stopCount: 5, scanned: 5 }, { id: "2", status: "PARTIAL", stopCount: 5, scanned: 3 }, { id: "3", status: "MISSED", stopCount: 4, scanned: 0 }], 95);
    expect(s).toMatchObject({ jobs: 3, completed: 1, partial: 1, missed: 1, stops: 14, scanned: 8, completionPct: 57.1, metSla: false });
    expect(patrolSummary([{ id: "1", status: "COMPLETED", stopCount: 4, scanned: 4 }], 95).metSla).toBe(true);
    expect(patrolSummary([], 95).metSla).toBeNull();
  });
});

describe("helpers", () => {
  it("counts by key, largest first", () => {
    expect(countBy(["a", "b", "a", "c", "a", "b"], (x) => x)).toEqual([{ key: "a", count: 3 }, { key: "b", count: 2 }, { key: "c", count: 1 }]);
  });
  it("summarises long narratives on a word boundary", () => {
    const s = summarise("word ".repeat(100), 50);
    expect(s.length).toBeLessThanOrEqual(51);
    expect(s.endsWith("…")).toBe(true);
    expect(summarise("  short\n text ")).toBe("short text");
  });
});
