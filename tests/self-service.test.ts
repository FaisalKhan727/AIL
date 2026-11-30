import { describe, expect, it } from "vitest";
import { fromZonedTime } from "date-fns-tz";
import {
  daysInclusive, describeWeekly, localDay, paidHours, patternToRows, rankCandidates, rowsToView, shiftLabel, shiftTouchesDates,
  type DayPattern,
} from "@/lib/scheduling/self-service";
import { checkShift, type EmployeeContext } from "@/lib/scheduling/conflicts";

const TZ = "Australia/Melbourne";
const at = (s: string) => fromZonedTime(s, TZ);

describe("rankCandidates", () => {
  const c = (name: string, warnings: number, weekHours: number, siteShifts: number) => ({ name, warnings: Array(warnings).fill("w"), weekHours, siteShifts });
  it("puts fewest warnings first, then fewest hours, then most site history, then name", () => {
    const out = rankCandidates([
      c("Dee", 1, 0, 9),
      c("Bea", 0, 30, 0),
      c("Cal", 0, 10, 0),
      c("Abe", 0, 10, 3),
      c("Aaron", 0, 10, 3),
    ]);
    expect(out.map((x) => x.name)).toEqual(["Aaron", "Abe", "Cal", "Bea", "Dee"]);
  });
  it("doesn't mutate its input", () => {
    const list = [c("B", 1, 0, 0), c("A", 0, 0, 0)];
    rankCandidates(list);
    expect(list[0].name).toBe("B");
  });
});

describe("shiftTouchesDates", () => {
  it("counts a shift on the day it starts", () => {
    expect(shiftTouchesDates({ start: at("2026-12-10T08:00"), end: at("2026-12-10T16:00") }, "2026-12-10", "2026-12-12", TZ)).toBe(true);
    expect(shiftTouchesDates({ start: at("2026-12-09T08:00"), end: at("2026-12-09T16:00") }, "2026-12-10", "2026-12-12", TZ)).toBe(false);
  });
  it("counts an overnight shift on the morning it finishes", () => {
    expect(shiftTouchesDates({ start: at("2026-12-09T22:00"), end: at("2026-12-10T06:00") }, "2026-12-10", "2026-12-10", TZ)).toBe(true);
  });
  it("doesn't count a shift ending exactly at midnight on the next day", () => {
    expect(shiftTouchesDates({ start: at("2026-12-09T16:00"), end: at("2026-12-10T00:00") }, "2026-12-10", "2026-12-10", TZ)).toBe(false);
  });
  it("uses local dates, not UTC", () => {
    // 07:00 Melbourne on the 13th is 20:00 UTC on the 12th.
    expect(shiftTouchesDates({ start: at("2026-12-13T07:00"), end: at("2026-12-13T15:00") }, "2026-12-13", "2026-12-13", TZ)).toBe(true);
    expect(localDay(at("2026-12-13T07:00"), TZ)).toBe("2026-12-13");
  });
});

describe("leave and hours helpers", () => {
  it("counts inclusive days across a month end", () => {
    expect(daysInclusive("2026-12-30", "2027-01-02")).toBe(4);
    expect(daysInclusive("2026-12-10", "2026-12-10")).toBe(1);
  });
  it("takes unpaid break off paid hours", () => {
    expect(paidHours({ start: at("2026-12-10T08:00"), end: at("2026-12-10T16:30"), breakMins: 30 })).toBe(8);
  });
  it("labels a shift for an SMS in local time", () => {
    expect(shiftLabel(at("2026-12-05T18:00"), at("2026-12-06T02:00"), TZ)).toBe("Sat 5 Dec 18:00–02:00");
  });
});

describe("availability pattern", () => {
  const week: DayPattern[] = [
    { dayOfWeek: 0, mode: "off" },
    { dayOfWeek: 1, mode: "all" },
    { dayOfWeek: 2, mode: "hours", start: "06:00", end: "14:00" },
    { dayOfWeek: 3, mode: "any" },
    { dayOfWeek: 4, mode: "any" },
    { dayOfWeek: 5, mode: "hours", start: "22:00", end: "06:00" },
    { dayOfWeek: 6, mode: "any" },
  ];
  it("stores nothing for no preference and round-trips the rest", () => {
    const rows = patternToRows(week);
    expect(rows).toHaveLength(4);
    const view = rowsToView(rows.map((r) => ({ ...r, date: null })), "2026-12-01");
    expect(view.weekly).toEqual(week.map((d) => (d.mode === "hours" ? d : { dayOfWeek: d.dayOfWeek, mode: d.mode })));
  });
  it("lists only upcoming one-off unavailable dates, in order", () => {
    const view = rowsToView([
      { kind: "UNAVAILABLE", dayOfWeek: null, date: "2026-12-20", startTime: null, endTime: null, note: "Wedding" },
      { kind: "UNAVAILABLE", dayOfWeek: null, date: "2026-11-01", startTime: null, endTime: null },
      { kind: "UNAVAILABLE", dayOfWeek: null, date: "2026-12-05", startTime: null, endTime: null },
    ], "2026-12-01");
    expect(view.dates).toEqual([{ date: "2026-12-05", note: null }, { date: "2026-12-20", note: "Wedding" }]);
  });
  it("summarises the week", () => {
    expect(describeWeekly(week)).toBe("Sun unavailable · Mon any time · Tue 06:00–14:00 · Fri 22:00–06:00");
  });
  it("is picked up by the conflict engine as a warning", () => {
    const rows = patternToRows(week).map((r) => ({ ...r, date: null }));
    const emp: EmployeeContext = {
      id: "g1", name: "Liam Nguyen", active: true, maxWeeklyHours: null, shifts: [],
      licences: [{ type: "SECURITY_1A", expiryDate: "2030-01-01", verification: "VERIFIED" }],
      availability: rows, leave: [],
    };
    const rules = { minBreakHours: 8, weeklyOtHours: 38, complianceBlock: true, tz: TZ };
    const site = { name: "QV", requiredLicences: [] };
    // 2026-12-06 is a Sunday (unavailable), 2026-12-08 a Tuesday (06:00–14:00 only).
    const sun = checkShift({ guardId: "g1", siteId: "s", start: at("2026-12-06T08:00"), end: at("2026-12-06T16:00") }, emp, site, rules);
    expect(sun.map((c) => [c.code, c.severity])).toEqual([["UNAVAILABLE", "warn"]]);
    const tue = checkShift({ guardId: "g1", siteId: "s", start: at("2026-12-08T10:00"), end: at("2026-12-08T18:00") }, emp, site, rules);
    expect(tue.map((c) => c.code)).toEqual(["OUTSIDE_AVAILABILITY"]);
    const tueOk = checkShift({ guardId: "g1", siteId: "s", start: at("2026-12-08T06:00"), end: at("2026-12-08T14:00") }, emp, site, rules);
    expect(tueOk).toEqual([]);
  });
});
