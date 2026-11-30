import { describe, expect, it } from "vitest";
import { fromZonedTime } from "date-fns-tz";
import { calculatePay, DEFAULT_RULES, type PayRules } from "@/lib/payroll";
import { priceShift } from "@/lib/billing";
import {
  addDays, bucketOf, bucketsBetween, budgetStatus, compareBudget, costByShift, daysBetween, localDate, margin, periodRange, presetRange,
  shiftPeriodStart, totalsOf, variance, type ShiftRow,
} from "@/lib/profitability";

const TZ = "Australia/Melbourne";
const at = (local: string) => fromZonedTime(local, TZ);
const none = new Set<string>();
// Test fixtures only; the app never invents rates.
const RULES: PayRules = { ...DEFAULT_RULES, minEngagementCasual: 0 };

const row = (over: Partial<ShiftRow>): ShiftRow => ({
  shiftId: "s", date: "2026-11-11", basis: "actual", clientId: "c1", clientName: "Client", siteId: "x1", siteName: "Site", guardId: "g1", guardName: "Guard",
  hours: 8, wages: 300, allowances: 0, super: 36, cost: 336, otHours: 0, otCost: 0, penaltyCost: 0,
  costed: true, billedHours: 8, revenue: 400, approved: true, invoiced: false, started: true, ...over,
});

describe("labour cost per shift", () => {
  it("costs a weekday day shift at the casual ordinary rate plus super", () => {
    // Wednesday 11 Nov 2026, 08:00–16:00, casual at $30 base: 125% = $37.50/h.
    const lines = calculatePay([{ id: "a", start: at("2026-11-11T08:00"), end: at("2026-11-11T16:00"), breakMins: 0 }], { employmentType: "CASUAL", baseRate: 30 }, RULES, none, TZ);
    const c = costByShift(lines, 12).get("a")!;
    expect(c.hours).toBe(8);
    expect(c.wages).toBe(300);
    expect(c.super).toBe(36);
    expect(c.cost).toBe(336);
    expect(c.otHours).toBe(0);
    expect(c.penaltyCost).toBe(0);
  });

  it("charges super on superable lines only (not overtime or reimbursements)", () => {
    const c = costByShift([
      { shiftId: "a", category: "ORDINARY", minutes: 600, amount: 300, superable: true },
      { shiftId: "a", category: "OT_150", minutes: 120, amount: 90, superable: false },
      { shiftId: "a", category: "ALLOWANCE", minutes: 0, amount: 20.73, superable: false }, // meal
      { shiftId: "a", category: "ALLOWANCE", minutes: 0, amount: 7.09, superable: true }, // first aid
    ], 12).get("a")!;
    expect(c.wages).toBe(417.82);
    expect(c.super).toBe(36.85); // 12% of 307.09
    expect(c.cost).toBe(454.67);
    expect(c.hours).toBe(12);
    expect(c.otHours).toBe(2);
    expect(c.otCost).toBe(90);
    expect(c.allowances).toBe(27.82);
  });

  it("puts weekend and night hours in penalty cost, and overtime past the daily threshold", () => {
    // Saturday 14 Nov 2026, 06:00–18:00 permanent at $30: 10 h Saturday (150%) then 2 h OT.
    const lines = calculatePay([{ id: "a", start: at("2026-11-14T06:00"), end: at("2026-11-14T18:00"), breakMins: 0 }], { employmentType: "FULL_TIME", baseRate: 30 }, RULES, none, TZ);
    const c = costByShift(lines, 12).get("a")!;
    expect(c.penaltyCost).toBe(450);
    expect(c.otHours).toBe(2);
    expect(c.otCost).toBe(90);
    expect(c.super).toBe(54); // 12% of the Saturday hours only
  });

  it("matches an independent calculation of cost, revenue and margin for one shift", () => {
    const shift = { start: at("2026-11-11T08:00"), end: at("2026-11-11T16:00"), breakMins: 30 };
    const c = costByShift(calculatePay([{ id: "a", ...shift }], { employmentType: "CASUAL", baseRate: 30 }, RULES, none, TZ), 12).get("a")!;
    const revenue = priceShift(shift, { base: 50 }, none, TZ).reduce((n, p) => n + p.amount, 0);
    // 7.5 h × $37.50 = $281.25; super 12% = $33.75; revenue 7.5 × $50 = $375.
    expect(c.cost).toBe(315);
    expect(revenue).toBe(375);
    expect(margin(revenue, c.cost)).toEqual({ margin: 60, marginPct: 16 });
  });
});

describe("margin and totals", () => {
  it("works out margin in dollars and percent, null percent with no revenue", () => {
    expect(margin(400, 336)).toEqual({ margin: 64, marginPct: 16 });
    expect(margin(0, 120)).toEqual({ margin: -120, marginPct: null });
    expect(margin(100, 150).marginPct).toBe(-50);
  });

  it("splits actual and estimated hours and leaves unrated sites out of revenue", () => {
    const t = totalsOf([
      row({ shiftId: "a" }),
      row({ shiftId: "b", basis: "estimated", approved: false, started: false }),
      row({ shiftId: "c", revenue: null, billedHours: null, siteId: "x2" }),
      row({ shiftId: "d", invoiced: true }),
    ]);
    expect(t.shifts).toBe(4);
    expect(t.hours).toBe(32);
    expect(t.actualHours).toBe(24);
    expect(t.estimatedHours).toBe(8);
    expect(t.revenue).toBe(1200);
    expect(t.cost).toBe(1344);
    expect(t.margin).toBe(-144);
    expect(t.marginPct).toBe(-12);
    expect(t.unratedHours).toBe(8);
    expect(t.billedHours).toBe(24);
    // Approved and not invoiced: a and c (d is invoiced, b isn't approved).
    expect(t.unbilledApprovedHours).toBe(16);
  });

  it("counts shifts without a pay rate as uncosted", () => {
    const t = totalsOf([row({ costed: false, wages: 0, super: 0, cost: 0 }), row({})]);
    expect(t.uncostedShifts).toBe(1);
    expect(t.cost).toBe(336);
  });

  it("reports penalty share of wages", () => {
    expect(totalsOf([row({ wages: 400, penaltyCost: 100 })]).penaltyShare).toBe(25);
    expect(totalsOf([]).penaltyShare).toBeNull();
  });
});

describe("buckets and ranges in the company's time zone", () => {
  it("dates a shift by its local start, across daylight saving changes", () => {
    // DST starts 2am Sunday 4 Oct 2026 in Melbourne. 00:30 that Sunday is
    // still Saturday in UTC.
    const sunEarly = at("2026-10-04T00:30");
    expect(sunEarly.toISOString().slice(0, 10)).toBe("2026-10-03");
    expect(localDate(sunEarly, TZ)).toBe("2026-10-04");
    expect(bucketOf(localDate(sunEarly, TZ), "WEEK")).toBe("2026-09-28");
    // DST ends 3am Sunday 5 Apr 2026; 00:30 Monday 6 Apr is the next week.
    const monEarly = at("2026-04-06T00:30");
    expect(localDate(monEarly, TZ)).toBe("2026-04-06");
    expect(bucketOf("2026-04-06", "WEEK")).toBe("2026-04-06");
    expect(bucketOf("2026-04-05", "WEEK")).toBe("2026-03-30");
    // 1 Nov 00:15 local is 31 Oct in UTC: it belongs to November.
    expect(bucketOf(localDate(at("2026-11-01T00:15"), TZ), "MONTH")).toBe("2026-11-01");
  });

  it("lists every week and month in a range", () => {
    expect(bucketsBetween("2026-11-04", "2026-11-20", "WEEK")).toEqual(["2026-11-02", "2026-11-09", "2026-11-16"]);
    expect(bucketsBetween("2026-11-15", "2027-01-02", "MONTH")).toEqual(["2026-11-01", "2026-12-01", "2027-01-01"]);
  });

  it("gives preset ranges from today's local date", () => {
    // Monday 30 Nov 2026.
    expect(presetRange("this_week", "2026-11-30")).toEqual({ start: "2026-11-30", end: "2026-12-06" });
    expect(presetRange("last_week", "2026-11-30")).toEqual({ start: "2026-11-23", end: "2026-11-29" });
    expect(presetRange("this_month", "2026-11-30")).toEqual({ start: "2026-11-01", end: "2026-11-30" });
    expect(presetRange("last_month", "2026-03-31")).toEqual({ start: "2026-02-01", end: "2026-02-28" });
    expect(presetRange("last_month", "2026-01-15")).toEqual({ start: "2025-12-01", end: "2025-12-31" });
  });

  it("moves between periods", () => {
    expect(periodRange("MONTH", "2026-02-10")).toEqual({ start: "2026-02-01", end: "2026-02-28" });
    expect(periodRange("WEEK", "2026-12-03")).toEqual({ start: "2026-11-30", end: "2026-12-06" });
    expect(shiftPeriodStart("MONTH", "2026-01-31", 1)).toBe("2026-02-01");
    expect(shiftPeriodStart("MONTH", "2026-01-01", -1)).toBe("2025-12-01");
    expect(shiftPeriodStart("WEEK", "2026-11-30", -1)).toBe("2026-11-23");
    expect(daysBetween("2026-11-01", addDays("2026-11-01", 29))).toBe(29);
  });
});

describe("budgets", () => {
  it("is on track up to 90%, at risk above it, over past 100%", () => {
    expect(budgetStatus(900, 1000)).toBe("on_track");
    expect(budgetStatus(901, 1000)).toBe("at_risk");
    expect(budgetStatus(1000, 1000)).toBe("at_risk");
    expect(budgetStatus(1000.01, 1000)).toBe("over");
    expect(budgetStatus(0, 1000)).toBe("on_track");
    expect(budgetStatus(500, null)).toBeNull();
    expect(budgetStatus(500, 0)).toBeNull();
  });

  it("works out variance against the budget", () => {
    expect(variance(1100, 1000)).toEqual({ amount: 100, pct: 10 });
    expect(variance(800, 1000)).toEqual({ amount: -200, pct: -20 });
    expect(variance(800, null)).toBeNull();
  });

  it("compares the forecast (to date plus rostered) with the budget", () => {
    const past = row({ cost: 600, hours: 16, revenue: 800 });
    const future = row({ basis: "estimated", approved: false, started: false, cost: 500, hours: 14, revenue: 700 });
    const cmp = compareBudget({ hours: null, labourCost: 1000, revenue: 1600, marginPct: 20 }, totalsOf([past]), totalsOf([past, future]));
    expect(cmp.actual.labourCost).toBe(600);
    expect(cmp.forecast.labourCost).toBe(1100);
    expect(cmp.variance.labourCost).toEqual({ amount: 100, pct: 10 });
    expect(cmp.variance.revenue?.amount).toBe(-100);
    expect(cmp.forecast.marginPct).toBe(26.7);
    expect(cmp.variance.marginPts).toBe(6.7);
    expect(cmp.status).toBe("over");
  });

  it("falls back to hours when there's no labour cost budget, and no status with no budget", () => {
    const t = totalsOf([row({ hours: 37 })]);
    expect(compareBudget({ hours: 40, labourCost: null, revenue: null, marginPct: null }, t, t).status).toBe("at_risk");
    expect(compareBudget(null, t, t).status).toBeNull();
  });
});
