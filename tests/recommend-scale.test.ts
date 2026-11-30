import { describe, expect, it } from "vitest";
import { recommend, type Person } from "@/lib/scheduling/recommend";

const tz = "Australia/Melbourne";
const rules = { minBreakHours: 8, weeklyOtHours: 38, complianceBlock: true, tz };
const lic = [{ type: "SECURITY_1A", expiryDate: new Date("2030-01-01"), verification: "VERIFIED" }] as never;

describe("recommendation scale", () => {
  it("1,000 employees and 300 open shifts well under 5 seconds, with no double-booking", () => {
    const base = Date.parse("2026-12-07T08:00:00+11:00");
    const people: Person[] = Array.from({ length: 1000 }, (_, i) => ({
      ctx: { id: `g${i}`, name: `Guard ${String(i).padStart(4, "0")}`, active: true, maxWeeklyHours: null, licences: lic, availability: [], leave: [],
        shifts: Array.from({ length: i % 5 }, (_, k) => ({ id: `e${i}-${k}`, start: new Date(base + (k * 24 + 12) * 3600_000), end: new Date(base + (k * 24 + 20) * 3600_000), breakMins: 0, siteName: "Other" })) },
      payRate: 30 + (i % 7), siteShifts: { [`s${i % 20}`]: i % 9 },
    }));
    const shifts = Array.from({ length: 300 }, (_, j) => {
      const start = new Date(base + (Math.floor(j / 43) * 24 + (j % 3) * 8) * 3600_000);
      return { id: `o${j}`, siteId: `s${j % 20}`, start, end: new Date(start.getTime() + 8 * 3600_000), breakMins: 30 };
    });
    const sites = new Map(Array.from({ length: 20 }, (_, k) => [`s${k}`, { name: `Site ${k}`, requiredLicences: [] }]));
    const t = performance.now();
    const r = recommend(shifts, people, sites, rules);
    const ms = performance.now() - t;
    console.log(`recommend: ${r.suggestions.length} suggested, ${r.unfilled.length} unfilled in ${Math.round(ms)} ms`);
    expect(r.suggestions.length + r.unfilled.length).toBe(300);
    expect(ms).toBeLessThan(5000);
    // No one is given overlapping shifts.
    const byGuard = new Map<string, { s: number; e: number }[]>();
    const at = new Map(shifts.map((s) => [s.id, s]));
    for (const s of r.suggestions) {
      const sh = at.get(s.shiftId)!;
      const list = byGuard.get(s.guardId) ?? [];
      expect(list.some((x) => x.s < sh.end.getTime() && x.e > sh.start.getTime())).toBe(false);
      list.push({ s: sh.start.getTime(), e: sh.end.getTime() });
      byGuard.set(s.guardId, list);
    }
  }, 30000);
});
