import { describe, expect, it } from "vitest";
import { AU_HOLIDAYS } from "@/lib/holidays-au";
import { AU_STATES, calculatePay, normaliseRules } from "@/lib/payroll";

const dow = (d: string) => new Date(`${d}T00:00:00Z`).getUTCDay();

describe("official holiday lists", () => {
  for (const st of AU_STATES) {
    const list = AU_HOLIDAYS[st];
    it(`${st}: valid, unique, 2026–27 dates`, () => {
      expect(list.length).toBeGreaterThan(15);
      const seen = new Set<string>();
      for (const h of list) {
        expect(h.date).toMatch(/^202[67]-\d{2}-\d{2}$/);
        expect(Number.isNaN(new Date(h.date).getTime())).toBe(false);
        expect(seen.has(h.date)).toBe(false);
        seen.add(h.date);
      }
    });
    it(`${st}: named days fall on the right weekday`, () => {
      for (const h of list) {
        if (/^Good Friday/.test(h.name)) expect(dow(h.date)).toBe(5);
        if (/^Easter Monday/.test(h.name)) expect(dow(h.date)).toBe(1);
        if (/^Easter Sunday/.test(h.name)) expect(dow(h.date)).toBe(0);
        if (/additional day|observed|Monday$/.test(h.name) && !/Anzac Day$/i.test(h.name)) expect([1, 2]).toContain(dow(h.date));
        if (/^(Labour Day|King's Birthday|Eight Hours Day|Canberra Day|Adelaide Cup Day|May Day|Picnic Day|Western Australia Day|Reconciliation Day)/.test(h.name)) expect(dow(h.date)).toBe(1);
      }
    });
  }
  it("part-day holidays are SA, NT (7pm) and QLD (6pm) Christmas Eve / New Year's Eve", () => {
    for (const st of AU_STATES) for (const h of AU_HOLIDAYS[st]) if (h.from) {
      expect(["SA", "NT", "QLD"]).toContain(st);
      expect(h.from).toBe(st === "QLD" ? "18:00" : "19:00");
      expect(h.date.slice(5)).toMatch(/^12-(24|31)$/);
    }
  });
});

describe("part-day public holiday pay", () => {
  const rules = normaliseRules({});
  const guard = { employmentType: "FULL_TIME" as const, baseRate: 30 };
  // Thu 24 Dec 2026 in Adelaide, 3pm to 11pm local; holiday from 7pm.
  const tz = "Australia/Adelaide";
  const shift = { id: "s", start: new Date("2026-12-24T04:30:00Z"), end: new Date("2026-12-24T12:30:00Z"), breakMins: 0, state: "SA" };
  it("only the hours after 7pm are at the public holiday rate", () => {
    const lines = calculatePay([shift], guard, rules, new Set(["2026-12-24@SA>19:00"]), tz);
    const ph = lines.filter((l) => l.category === "PUBLIC_HOLIDAY").reduce((n, l) => n + l.minutes, 0);
    expect(ph).toBe(240);
  });
  it("doesn't apply in other states", () => {
    const lines = calculatePay([{ ...shift, state: "VIC" }], guard, rules, new Set(["2026-12-24@SA>19:00"]), tz);
    expect(lines.some((l) => l.category === "PUBLIC_HOLIDAY")).toBe(false);
  });
});
