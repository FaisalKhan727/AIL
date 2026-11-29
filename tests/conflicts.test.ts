import { describe, expect, it } from "vitest";
import { fromZonedTime } from "date-fns-tz";
import { checkShift, hasBlock, type EmployeeContext } from "@/lib/scheduling/conflicts";

const TZ = "Australia/Melbourne";
const at = (s: string) => fromZonedTime(s, TZ);
const rules = { minBreakHours: 8, weeklyOtHours: 38, complianceBlock: true, tz: TZ };
const site = { name: "Crown Casino", requiredLicences: [] as string[] };
const goodLicence = { type: "SECURITY_1A", expiryDate: "2030-01-01", verification: "VERIFIED" };
const emp = (over: Partial<EmployeeContext> = {}): EmployeeContext => ({
  id: "g1", name: "Liam Nguyen", active: true, maxWeeklyHours: null, shifts: [], licences: [goodLicence], availability: [], leave: [], ...over,
});
const shift = (start: string, end: string, extra = {}) => ({ guardId: "g1", siteId: "s1", start: at(start), end: at(end), ...extra });
const codes = (c: { code: string }[]) => c.map((x) => x.code).sort();

describe("checkShift", () => {
  it("passes a clean shift", () => {
    expect(checkShift(shift("2026-12-02T08:00", "2026-12-02T16:00"), emp(), site, rules)).toEqual([]);
  });
  it("blocks a double booking", () => {
    const c = checkShift(shift("2026-12-02T08:00", "2026-12-02T16:00"), emp({ shifts: [{ id: "x", start: at("2026-12-02T14:00"), end: at("2026-12-02T22:00"), breakMins: 0, siteName: "QV" }] }), site, rules);
    expect(codes(c)).toContain("OVERLAP");
    expect(hasBlock(c)).toBe(true);
  });
  it("ignores the shift's own saved copy when editing", () => {
    const c = checkShift({ ...shift("2026-12-02T09:00", "2026-12-02T17:00"), id: "x" }, emp({ shifts: [{ id: "x", start: at("2026-12-02T08:00"), end: at("2026-12-02T16:00"), breakMins: 0, siteName: "Crown" }] }), site, rules);
    expect(c).toEqual([]);
  });
  it("warns about less than 8 hours off, but not back-to-back work", () => {
    const prev = { id: "p", start: at("2026-12-01T14:00"), end: at("2026-12-01T22:00"), breakMins: 0, siteName: "QV" };
    expect(codes(checkShift(shift("2026-12-02T04:00", "2026-12-02T12:00"), emp({ shifts: [prev] }), site, rules))).toEqual(["REST_GAP"]);
    expect(checkShift(shift("2026-12-01T22:30", "2026-12-02T02:00"), emp({ shifts: [prev] }), site, rules)).toEqual([]);
  });
  it("warns about weekly overtime and the employee's own limit", () => {
    const week = ["2026-11-30", "2026-12-01", "2026-12-02", "2026-12-03"].map((d, i) => ({ id: `w${i}`, start: at(`${d}T08:00`), end: at(`${d}T18:00`), breakMins: 0, siteName: "QV" }));
    const c = checkShift(shift("2026-12-04T08:00", "2026-12-04T16:00"), emp({ shifts: week, maxWeeklyHours: 40 }), site, rules);
    expect(codes(c)).toEqual(["MAX_HOURS", "WEEKLY_OVERTIME"]);
    expect(c.find((x) => x.code === "WEEKLY_OVERTIME")!.message).toContain("48 h");
  });
  it("blocks approved leave and warns about pending leave", () => {
    expect(codes(checkShift(shift("2026-12-02T08:00", "2026-12-02T16:00"), emp({ leave: [{ status: "APPROVED", type: "ANNUAL", startDate: "2026-12-01", endDate: "2026-12-05" }] }), site, rules))).toEqual(["LEAVE"]);
    expect(codes(checkShift(shift("2026-12-02T08:00", "2026-12-02T16:00"), emp({ leave: [{ status: "PENDING", type: "PERSONAL", startDate: "2026-12-02", endDate: "2026-12-02" }] }), site, rules))).toEqual(["LEAVE_PENDING"]);
  });
  it("checks availability in local time, including overnight windows", () => {
    // Wednesday 2 Dec 2026 is day 3
    expect(codes(checkShift(shift("2026-12-02T08:00", "2026-12-02T16:00"), emp({ availability: [{ kind: "UNAVAILABLE", dayOfWeek: 3, date: null, startTime: null, endTime: null }] }), site, rules))).toEqual(["UNAVAILABLE"]);
    const nights = [{ kind: "AVAILABLE", dayOfWeek: 3, date: null, startTime: "18:00", endTime: "06:00" }];
    expect(checkShift(shift("2026-12-02T22:00", "2026-12-03T06:00"), emp({ availability: nights }), site, rules)).toEqual([]);
    expect(codes(checkShift(shift("2026-12-02T08:00", "2026-12-02T16:00"), emp({ availability: nights }), site, rules))).toEqual(["OUTSIDE_AVAILABILITY"]);
  });
  it("applies licence rules and site requirements", () => {
    expect(codes(checkShift(shift("2026-12-02T08:00", "2026-12-02T16:00"), emp({ licences: [] }), site, rules))).toEqual(["LICENCE"]);
    expect(hasBlock(checkShift(shift("2026-12-02T08:00", "2026-12-02T16:00"), emp({ licences: [] }), site, { ...rules, complianceBlock: false }))).toBe(false);
    const venue = { name: "Crown Casino", requiredLicences: ["SECURITY_2A"] };
    const c = checkShift(shift("2026-12-02T08:00", "2026-12-02T16:00"), emp(), venue, rules);
    expect(codes(c)).toEqual(["SITE_LICENCE"]);
  });
  it("only checks the shape of an open shift", () => {
    expect(checkShift({ ...shift("2026-12-02T08:00", "2026-12-02T07:00"), guardId: null }, null, site, rules).map((c) => c.code)).toEqual(["INVALID_TIMES"]);
  });
});
