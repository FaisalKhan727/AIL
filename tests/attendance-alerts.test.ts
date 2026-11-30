import { describe, expect, it } from "vitest";
import { attendanceProblems } from "@/lib/attendance-alerts";

const at = (h: number, m = 0) => new Date(Date.UTC(2026, 11, 1, h, m));
const base = { startAt: at(8), endAt: at(16), clockInAt: null, clockOutAt: null, offSite: false };
const o = { graceMins: 10 };

describe("attendance problems", () => {
  it("nothing before the grace period ends", () => expect(attendanceProblems(base, at(8, 10), o)).toEqual([]));
  it("no clock-in after grace", () => expect(attendanceProblems(base, at(8, 11), o)).toEqual(["NO_CLOCK_IN"]));
  it("no clock-in isn't reported once the shift is over", () => expect(attendanceProblems(base, at(17), o)).toEqual([]));
  it("late clock-in", () => expect(attendanceProblems({ ...base, clockInAt: at(8, 25) }, at(9), o)).toEqual(["LATE"]));
  it("on time within grace", () => expect(attendanceProblems({ ...base, clockInAt: at(8, 9) }, at(9), o)).toEqual([]));
  it("off site", () => expect(attendanceProblems({ ...base, clockInAt: at(8), offSite: true }, at(9), o)).toEqual(["OFF_SITE"]));
  it("missing clock-out after 30 minutes", () => {
    const s = { ...base, clockInAt: at(8) };
    expect(attendanceProblems(s, at(16, 30), o)).toEqual([]);
    expect(attendanceProblems(s, at(16, 31), o)).toEqual(["NO_CLOCK_OUT"]);
  });
  it("early finish", () => {
    expect(attendanceProblems({ ...base, clockInAt: at(8), clockOutAt: at(15, 45) }, at(17), o)).toEqual(["EARLY_FINISH"]);
    expect(attendanceProblems({ ...base, clockInAt: at(8), clockOutAt: at(15, 50) }, at(17), o)).toEqual([]);
  });
  it("overnight shift", () => {
    const s = { ...base, startAt: at(22), endAt: new Date(at(22).getTime() + 8 * 3600_000) };
    expect(attendanceProblems(s, at(23), o)).toEqual(["NO_CLOCK_IN"]);
  });
});
