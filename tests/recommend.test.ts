import { describe, expect, it } from "vitest";
import { recommend, type Person } from "@/lib/scheduling/recommend";
import type { EmployeeContext } from "@/lib/scheduling/conflicts";

const tz = "Australia/Melbourne";
const rules = { minBreakHours: 8, weeklyOtHours: 38, complianceBlock: true, tz };
const lic = [{ type: "SECURITY_1A", expiryDate: new Date("2030-01-01"), verification: "VERIFIED" }];
const at = (d: string, h: number) => new Date(`${d}T${String(h).padStart(2, "0")}:00:00+11:00`);
const ctx = (id: string, extra: Partial<EmployeeContext> = {}): EmployeeContext => ({ id, name: id, active: true, maxWeeklyHours: null, shifts: [], licences: lic as never, availability: [], leave: [], ...extra });
const person = (id: string, extra: Partial<EmployeeContext> = {}, p: Partial<Person> = {}): Person => ({ ctx: ctx(id, extra), payRate: 30, siteShifts: {}, ...p });
const sites = new Map([["s1", { name: "Crown", requiredLicences: [] }], ["s2", { name: "Airport", requiredLicences: ["SECURITY_2A"] }]]);
const sh = (id: string, d: string, h: number, len = 8, siteId = "s1") => ({ id, siteId, start: at(d, h), end: new Date(at(d, h).getTime() + len * 3600_000), breakMins: 0 });

describe("roster recommendations", () => {
  it("never suggests a double-booking, including against its own suggestions", () => {
    const r = recommend([sh("a", "2026-12-07", 8), sh("b", "2026-12-07", 10)], [person("Ann")], sites, rules);
    expect(r.suggestions).toHaveLength(1);
    expect(r.unfilled).toHaveLength(1);
    expect(r.unfilled[0].reason).toMatch(/already working/);
  });
  it("spreads hours: the person with fewer hours that week gets it", () => {
    const busy = person("Ann", { shifts: [{ id: "x", start: at("2026-12-07", 0), end: at("2026-12-07", 6), breakMins: 0, siteName: "Crown" }] });
    const r = recommend([sh("a", "2026-12-08", 8)], [busy, person("Bob")], sites, rules);
    expect(r.suggestions[0].name).toBe("Bob");
  });
  it("avoids overtime when someone else can work it", () => {
    const week = Array.from({ length: 4 }, (_, i) => ({ id: `w${i}`, start: at(`2026-12-${String(7 + i).padStart(2, "0")}`, 8), end: at(`2026-12-${String(7 + i).padStart(2, "0")}`, 18), breakMins: 0, siteName: "Crown" }));
    const r = recommend([sh("a", "2026-12-12", 8)], [person("Ann", { shifts: week }, { siteShifts: { s1: 10 } }), person("Bob")], sites, rules);
    expect(r.suggestions[0].name).toBe("Bob");
  });
  it("prefers people who know the location when hours are equal", () => {
    const r = recommend([sh("a", "2026-12-08", 8)], [person("Ann"), person("Bob", {}, { siteShifts: { s1: 5 } })], sites, rules);
    expect(r.suggestions[0].name).toBe("Bob");
    expect(r.suggestions[0].reasons.join(" ")).toMatch(/Worked here 5 times/);
  });
  it("prefers the cheaper rate when everything else is equal", () => {
    const r = recommend([sh("a", "2026-12-08", 8)], [person("Ann", {}, { payRate: 35 }), person("Bob", {}, { payRate: 31 })], sites, rules);
    expect(r.suggestions[0].name).toBe("Bob");
  });
  it("excludes unavailable people, licence requirements and approved leave", () => {
    const unavailable = person("Ann", { availability: [{ kind: "UNAVAILABLE", dayOfWeek: 2, date: null, startTime: null, endTime: null }] });
    const onLeave = person("Cat", { leave: [{ status: "APPROVED", type: "ANNUAL", startDate: "2026-12-08", endDate: "2026-12-08" }] });
    const r = recommend([sh("a", "2026-12-08", 8)], [unavailable, onLeave, person("Bob")], sites, rules);
    expect(r.suggestions.map((s) => s.name)).toEqual(["Bob"]);
    const r2 = recommend([sh("b", "2026-12-08", 8, 8, "s2")], [person("Bob")], sites, rules);
    expect(r2.unfilled[0].reason).toMatch(/licence/);
  });
  it("fills the hardest shift first", () => {
    // Only Ann holds the airport licence; Bob can do Crown. Greedy-by-time would give Ann Crown first.
    const ann = person("Ann", { licences: [...lic, { type: "SECURITY_2A", expiryDate: new Date("2030-01-01"), verification: "VERIFIED" }] as never }, { siteShifts: { s1: 10 } });
    const r = recommend([sh("crown", "2026-12-08", 8), sh("air", "2026-12-08", 9, 8, "s2")], [ann, person("Bob")], sites, rules);
    expect(Object.fromEntries(r.suggestions.map((s) => [s.shiftId, s.name]))).toEqual({ crown: "Bob", air: "Ann" });
  });
  it("is deterministic", () => {
    const run = () => recommend([sh("a", "2026-12-08", 8), sh("b", "2026-12-09", 8)], [person("Bob"), person("Ann")], sites, rules).suggestions.map((s) => `${s.shiftId}:${s.name}`);
    expect(run()).toEqual(run());
    expect(run()[0]).toBe("a:Ann");
  });
  it("does not change the caller's contexts", () => {
    const p = person("Ann");
    recommend([sh("a", "2026-12-08", 8)], [p], sites, rules);
    expect(p.ctx.shifts).toHaveLength(0);
  });
});
