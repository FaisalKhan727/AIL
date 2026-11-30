import { describe, expect, it } from "vitest";
import { fromZonedTime } from "date-fns-tz";
import {
  stateFromTz,
  DEFAULT_RULES,
  calculatePay,
  hourlyRate,
  normaliseRules,
  paidMinutes,
  payTotals,
  periodFor,
  shiftPeriod,
  timesheetFlags,
  weekKey,
} from "@/lib/payroll";

const TZ = "Australia/Melbourne";
const at = (local: string) => fromZonedTime(local, TZ);
const shift = (id: string, start: string, end: string, breakMins = 0) => ({ id, start: at(start), end: at(end), breakMins });
const perm = { employmentType: "FULL_TIME", baseRate: 30 };
const casual = { employmentType: "CASUAL", baseRate: 30 };
const none = new Set<string>();
const byCat = (lines: { category: string; minutes: number }[]) =>
  lines.reduce<Record<string, number>>((m, l) => ((m[l.category] = (m[l.category] ?? 0) + l.minutes), m), {});

// 2026-11-11 is a Wednesday, 2026-11-14 a Saturday, 2026-11-15 a Sunday.
describe("calculatePay — classification", () => {
  it("pays a weekday day shift as ordinary hours", () => {
    const l = calculatePay([shift("a", "2026-11-11T09:00", "2026-11-11T17:00")], perm, DEFAULT_RULES, none, TZ);
    expect(byCat(l)).toEqual({ ORDINARY: 480 });
    expect(l[0].amount).toBe(240);
  });

  it("splits a weekday evening shift at the night-band start", () => {
    const l = calculatePay([shift("a", "2026-11-11T14:00", "2026-11-11T22:00")], perm, DEFAULT_RULES, none, TZ);
    expect(byCat(l)).toEqual({ ORDINARY: 240, NIGHT: 240 });
  });

  it("moves to Saturday rates at midnight Friday", () => {
    const l = calculatePay([shift("a", "2026-11-13T22:00", "2026-11-14T06:00")], perm, DEFAULT_RULES, none, TZ);
    expect(byCat(l)).toEqual({ NIGHT: 120, SATURDAY: 360 });
    expect(l.find((x) => x.category === "SATURDAY")?.workDate).toBe("2026-11-14");
  });

  it("pays Sunday at the Sunday rate, all day", () => {
    const l = calculatePay([shift("a", "2026-11-15T06:00", "2026-11-15T14:00")], perm, DEFAULT_RULES, none, TZ);
    expect(byCat(l)).toEqual({ SUNDAY: 480 });
    expect(l[0].amount).toBe(480);
  });

  it("lets a public holiday override the weekday", () => {
    const l = calculatePay([shift("a", "2026-11-03T08:00", "2026-11-03T16:00")], perm, DEFAULT_RULES, new Set(["2026-11-03"]), TZ);
    expect(byCat(l)).toEqual({ PUBLIC_HOLIDAY: 480 });
    expect(l[0].amount).toBe(600);
  });

  it("applies the casual table, which includes the casual loading", () => {
    const l = calculatePay([shift("a", "2026-11-11T09:00", "2026-11-11T17:00")], casual, DEFAULT_RULES, none, TZ);
    expect(l[0].multiplier).toBe(1.25);
    expect(l[0].amount).toBe(300);
  });

  it("handles the daylight-saving change in April without losing an hour of pay", () => {
    // Clocks go back at 03:00 on Sun 5 Apr 2026 in Melbourne: 22:00→06:00 is 9 real hours.
    const l = calculatePay([shift("a", "2026-04-04T22:00", "2026-04-05T06:00")], perm, DEFAULT_RULES, none, TZ);
    expect(l.reduce((n, x) => n + x.minutes, 0)).toBe(540);
  });
});

describe("calculatePay — pay guide rates", () => {
  it("pays casual overtime without the casual loading", () => {
    const rules = { ...DEFAULT_RULES, dailyOtHours: 8 };
    const l = calculatePay([shift("a", "2026-11-11T06:00", "2026-11-11T17:00")], casual, rules, none, TZ);
    expect(l.find((x) => x.category === "ORDINARY")?.multiplier).toBe(1.25);
    expect(l.find((x) => x.category === "OT_150")?.multiplier).toBe(1.5);
    expect(l.find((x) => x.category === "OT_200")?.multiplier).toBe(2);
  });

  it("pays a permanent night worker's weekday night hours at 130% (155% casual)", () => {
    const night = shift("a", "2026-11-11T22:00", "2026-11-12T06:00");
    const p = calculatePay([night], { ...perm, permanentNight: true }, DEFAULT_RULES, none, TZ);
    expect(byCat(p)).toEqual({ PERMANENT_NIGHT: 480 });
    expect(p[0].multiplier).toBe(1.3);
    const c = calculatePay([night], { ...casual, permanentNight: true }, DEFAULT_RULES, none, TZ);
    expect(c[0].multiplier).toBe(1.55);
  });

  it("leaves weekend hours at weekend rates for permanent night workers", () => {
    const l = calculatePay([shift("a", "2026-11-13T22:00", "2026-11-14T06:00")], { ...perm, permanentNight: true }, DEFAULT_RULES, none, TZ);
    expect(byCat(l)).toEqual({ PERMANENT_NIGHT: 120, SATURDAY: 360 });
  });

  it("matches the pay guide's Level 1 dollar rates", () => {
    // 2024 pay guide: base $26.22; Sat $39.33; Sun $52.44; PH $65.55; night span $31.91; permanent night $34.09;
    // casual $32.78, Sat $45.89, Sun $59.00, PH $72.11, night $38.46, permanent night $40.64, overtime $39.33 / $52.44.
    const base = 26.22;
    const r = (m: number) => hourlyRate(base, m);
    const P = DEFAULT_RULES.permanent, C = DEFAULT_RULES.casual;
    expect([r(P.SATURDAY), r(P.SUNDAY), r(P.PUBLIC_HOLIDAY), r(P.NIGHT), r(P.PERMANENT_NIGHT)]).toEqual([39.33, 52.44, 65.55, 31.91, 34.09]);
    expect([r(C.ORDINARY), r(C.SATURDAY), r(C.SUNDAY), r(C.PUBLIC_HOLIDAY), r(C.NIGHT), r(C.PERMANENT_NIGHT)]).toEqual([32.78, 45.89, 59.0, 72.11, 38.46, 40.64]);
    expect([r(C.OT_150), r(C.OT_200), r(C.OT_SUNDAY), r(C.OT_PUBLIC_HOLIDAY)]).toEqual([39.33, 52.44, 52.44, 65.55]);
  });
});

describe("calculatePay — breaks and overtime", () => {
  it("takes the unpaid break out pro rata", () => {
    const l = calculatePay([shift("a", "2026-11-11T14:00", "2026-11-11T22:00", 30)], perm, DEFAULT_RULES, none, TZ);
    expect(byCat(l)).toEqual({ ORDINARY: 225, NIGHT: 225 });
  });

  it("puts hours past the daily limit into overtime, first two hours at 150%", () => {
    const rules = { ...DEFAULT_RULES, dailyOtHours: 8 };
    const l = calculatePay([shift("a", "2026-11-11T06:00", "2026-11-11T17:00")], perm, rules, none, TZ);
    expect(byCat(l)).toEqual({ ORDINARY: 480, OT_150: 120, OT_200: 60 });
  });

  it("uses the Sunday overtime rate for overtime worked on a Sunday", () => {
    const rules = { ...DEFAULT_RULES, dailyOtHours: 8 };
    const l = calculatePay([shift("a", "2026-11-15T06:00", "2026-11-15T16:00")], perm, rules, none, TZ);
    expect(byCat(l)).toEqual({ SUNDAY: 480, OT_SUNDAY: 120 });
  });

  it("applies the weekly ordinary-hours limit in the order hours were worked", () => {
    const rules = { ...DEFAULT_RULES, weeklyOtHours: 20 };
    const l = calculatePay(
      [shift("c", "2026-11-11T09:00", "2026-11-11T17:00"), shift("a", "2026-11-09T09:00", "2026-11-09T17:00"), shift("b", "2026-11-10T09:00", "2026-11-10T17:00")],
      perm, rules, none, TZ,
    );
    expect(byCat(l.filter((x) => x.shiftId === "a"))).toEqual({ ORDINARY: 480 });
    expect(byCat(l.filter((x) => x.shiftId === "b"))).toEqual({ ORDINARY: 480 });
    expect(byCat(l.filter((x) => x.shiftId === "c"))).toEqual({ ORDINARY: 240, OT_150: 120, OT_200: 120 });
  });

  it("resets the weekly limit each Monday", () => {
    const rules = { ...DEFAULT_RULES, weeklyOtHours: 8 };
    const l = calculatePay([shift("a", "2026-11-13T09:00", "2026-11-13T17:00"), shift("b", "2026-11-16T09:00", "2026-11-16T17:00")], perm, rules, none, TZ);
    expect(byCat(l)).toEqual({ ORDINARY: 960 });
  });

  it("can exempt casuals from the weekly limit", () => {
    const rules = { ...DEFAULT_RULES, weeklyOtHours: 8, weeklyOtCasual: false };
    const l = calculatePay([shift("a", "2026-11-09T09:00", "2026-11-09T17:00"), shift("b", "2026-11-10T09:00", "2026-11-10T17:00")], casual, rules, none, TZ);
    expect(byCat(l)).toEqual({ ORDINARY: 960 });
  });
});

describe("totals", () => {
  it("calculates super on ordinary time earnings only", () => {
    const rules = { ...DEFAULT_RULES, dailyOtHours: 8 };
    const l = calculatePay([shift("a", "2026-11-11T06:00", "2026-11-11T16:00")], perm, rules, none, TZ);
    const t = payTotals(l, 12);
    expect(t.gross).toBe(240 + 90);
    expect(t.ote).toBe(240);
    expect(t.super).toBe(28.8);
    expect(t.hours).toBe(10);
  });
});

describe("normaliseRules", () => {
  it("keeps valid overrides and drops nonsense", () => {
    const r = normaliseRules({ superRate: 11.5, nightStart: "19:00", dailyOtHours: -4, permanent: { SATURDAY: 1.6, SUNDAY: "lots" } });
    expect(r.superRate).toBe(11.5);
    expect(r.nightStart).toBe("19:00");
    expect(r.dailyOtHours).toBe(DEFAULT_RULES.dailyOtHours);
    expect(r.permanent.SATURDAY).toBe(1.6);
    expect(r.permanent.SUNDAY).toBe(DEFAULT_RULES.permanent.SUNDAY);
  });
});

describe("pay periods", () => {
  it("finds the weekly and fortnightly period containing a date", () => {
    expect(periodFor("2026-11-14", "WEEKLY", "2026-01-05")).toEqual({ start: "2026-11-09", end: "2026-11-15" });
    expect(periodFor("2026-11-14", "FORTNIGHTLY", "2026-01-05")).toEqual({ start: "2026-11-09", end: "2026-11-22" });
    expect(periodFor("2026-11-08", "FORTNIGHTLY", "2026-01-05")).toEqual({ start: "2026-10-26", end: "2026-11-08" });
    expect(periodFor("2025-12-30", "WEEKLY", "2026-01-05")).toEqual({ start: "2025-12-29", end: "2026-01-04" });
  });
  it("steps to the previous and next period", () => {
    expect(shiftPeriod({ start: "2026-11-02", end: "2026-11-15" }, -1)).toEqual({ start: "2026-10-19", end: "2026-11-01" });
    expect(shiftPeriod({ start: "2026-11-09", end: "2026-11-15" }, 1)).toEqual({ start: "2026-11-16", end: "2026-11-22" });
  });
  it("keys weeks by their Monday", () => {
    expect(weekKey("2026-11-15")).toBe("2026-11-09");
    expect(weekKey("2026-11-09")).toBe("2026-11-09");
  });
});

describe("timesheet checks", () => {
  const base = { startAt: at("2026-11-11T18:00"), endAt: at("2026-11-12T02:00"), clockInAt: null, clockOutAt: null, workedStart: null, workedEnd: null, breakMins: 0 };
  const now = at("2026-11-12T09:00");
  it("flags a past shift with no clock-in", () => {
    expect(timesheetFlags(base, now).map((f) => f.code)).toEqual(["NO_CLOCK_IN"]);
  });
  it("doesn't flag a shift whose times the office entered by hand", () => {
    expect(timesheetFlags({ ...base, workedStart: base.startAt, workedEnd: base.endAt }, now)).toEqual([]);
  });
  it("flags late starts, missing clock-outs and long shifts", () => {
    const f = timesheetFlags({ ...base, clockInAt: at("2026-11-11T18:40"), workedStart: at("2026-11-11T18:40"), endAt: at("2026-11-12T08:00") }, now);
    expect(f.map((x) => x.code)).toEqual(["NO_CLOCK_OUT", "LATE", "LONG_SHIFT"]);
  });
  it("paidMinutes never goes negative", () => {
    expect(paidMinutes({ start: at("2026-11-11T09:00"), end: at("2026-11-11T09:20"), breakMins: 30 })).toBe(0);
  });
});

describe("calculatePay — less than 8 hours between shifts", () => {
  // Wed 14:00–22:00, then back at Thu 04:00: 6 hours off.
  const late = shift("a", "2026-11-11T14:00", "2026-11-11T22:00");
  const early = shift("b", "2026-11-12T04:00", "2026-11-12T10:00");

  it("pays the shift that starts too soon at 200%", () => {
    const l = calculatePay([late, early], perm, DEFAULT_RULES, none, TZ).filter((x) => x.shiftId === "b");
    expect(byCat(l)).toEqual({ SHORT_BREAK: 360 });
    expect(l[0].multiplier).toBe(2);
    expect(l[0].amount).toBe(360);
  });

  it("pays casuals 225% (pay guide: L1 $59.00)", () => {
    const l = calculatePay([late, early], casual, DEFAULT_RULES, none, TZ).filter((x) => x.shiftId === "b");
    expect(l[0].multiplier).toBe(2.25);
    expect(hourlyRate(26.22, DEFAULT_RULES.casual.SHORT_BREAK)).toBe(59);
    expect(hourlyRate(26.22, DEFAULT_RULES.permanent.SHORT_BREAK)).toBe(52.44);
  });

  it("doesn't apply after 8 hours off, when waived, or when switched off", () => {
    const ok = shift("b", "2026-11-12T06:00", "2026-11-12T12:00");
    expect(byCat(calculatePay([late, ok], perm, DEFAULT_RULES, none, TZ).filter((x) => x.shiftId === "b"))).toEqual({ ORDINARY: 360 });
    const waived = { ...early, shortBreakWaived: true };
    expect(byCat(calculatePay([late, waived], perm, DEFAULT_RULES, none, TZ).filter((x) => x.shiftId === "b"))).toEqual({ NIGHT: 120, ORDINARY: 240 });
    const off = { ...DEFAULT_RULES, minBreakHours: 0 };
    expect(byCat(calculatePay([late, early], perm, off, none, TZ).filter((x) => x.shiftId === "b"))).toEqual({ NIGHT: 120, ORDINARY: 240 });
  });

  it("treats back-to-back shifts (under an hour apart) as one stretch, not a short break", () => {
    const next = shift("b", "2026-11-11T22:30", "2026-11-12T02:00");
    expect(calculatePay([late, next], perm, DEFAULT_RULES, none, TZ).some((x) => x.category === "SHORT_BREAK")).toBe(false);
  });

  it("checks the first shift against the previous period's last shift", () => {
    const l = calculatePay([early], perm, DEFAULT_RULES, none, TZ, { priorEnd: at("2026-11-11T22:00") });
    expect(byCat(l)).toEqual({ SHORT_BREAK: 360 });
  });

  it("keeps the higher public holiday rate", () => {
    const l = calculatePay([early], perm, DEFAULT_RULES, new Set(["2026-11-12"]), TZ, { priorEnd: at("2026-11-11T22:00") });
    expect(byCat(l)).toEqual({ PUBLIC_HOLIDAY: 360 });
  });

  it("pays all overtime in a short-break shift at the higher rate", () => {
    const long = shift("b", "2026-11-12T04:00", "2026-11-12T16:00"); // 12 h: 2 h overtime
    const l = calculatePay([long], perm, DEFAULT_RULES, none, TZ, { priorEnd: at("2026-11-11T22:00") });
    expect(byCat(l)).toEqual({ SHORT_BREAK: 600, OT_200: 120 });
  });

  it("flags the timesheet", () => {
    const base = { startAt: at("2026-11-12T04:00"), endAt: at("2026-11-12T10:00"), clockInAt: at("2026-11-12T04:00"), clockOutAt: at("2026-11-12T10:00"), workedStart: null, workedEnd: null, breakMins: 0 };
    const now = at("2026-11-13T00:00");
    expect(timesheetFlags(base, now, { gapMins: 360, minBreakHours: 8 }).map((f) => f.code)).toContain("SHORT_BREAK");
    expect(timesheetFlags(base, now, { gapMins: 360, minBreakHours: 8, shortBreakWaived: true }).map((f) => f.code)).not.toContain("SHORT_BREAK");
    expect(timesheetFlags(base, now, { gapMins: 600, minBreakHours: 8 }).map((f) => f.code)).not.toContain("SHORT_BREAK");
  });
});

describe("calculatePay — allowances", () => {
  const allowances = (l: ReturnType<typeof calculatePay>) => l.filter((x) => x.category === "ALLOWANCE").map((x) => [x.allowance!.code, x.allowance!.units, x.amount]);
  const days = ["2026-11-09", "2026-11-10", "2026-11-11", "2026-11-12", "2026-11-13", "2026-11-14"]; // Mon–Sat
  const week = days.map((d, i) => shift(`s${i}`, `${d}T09:00`, `${d}T15:00`));

  it("pays first aid per shift, capped at $35.22 a week", () => {
    const l = calculatePay(week, { ...perm, allowances: ["FIRST_AID"] }, DEFAULT_RULES, none, TZ);
    const fa = l.filter((x) => x.allowance?.code === "FIRST_AID");
    expect(fa.map((x) => x.amount)).toEqual([7.09, 7.09, 7.09, 7.09, 6.86]); // 5 × 7.09 = 35.45 → capped
    expect(fa.reduce((n, x) => n + x.amount, 0)).toBeCloseTo(35.22, 2);
    expect(fa.every((x) => x.superable)).toBe(true);
    // The capped shift is a part unit, so units × rate still equals the amount.
    expect(fa[4].allowance!.units).toBe(0.9676);
  });

  it("starts the cap again the next week", () => {
    const next = shift("n", "2026-11-16T09:00", "2026-11-16T15:00");
    const l = calculatePay([...week, next], { ...perm, allowances: ["FIRST_AID"] }, DEFAULT_RULES, none, TZ);
    expect(l.find((x) => x.shiftId === "n" && x.category === "ALLOWANCE")?.amount).toBe(7.09);
  });

  it("pays a site's hourly allowance on paid hours", () => {
    const s = { ...shift("a", "2026-11-11T09:00", "2026-11-11T17:00", 30), siteAllowances: ["AVIATION"] };
    expect(allowances(calculatePay([s], perm, DEFAULT_RULES, none, TZ))).toEqual([["AVIATION", 7.5, 14.63]]);
  });

  it("pays a weekly allowance once per week however many shifts", () => {
    const l = calculatePay(week, { ...perm, allowances: ["SUPERVISION_1_5"] }, DEFAULT_RULES, none, TZ);
    expect(allowances(l)).toEqual([["SUPERVISION_1_5", 1, 43.98]]);
  });

  it("pays claims by quantity, with reimbursements left out of super", () => {
    const s = { ...shift("a", "2026-11-11T09:00", "2026-11-11T17:00"), claims: [{ code: "MEAL", qty: 1 }, { code: "VEHICLE_CAR", qty: 42 }] };
    const l = calculatePay([s], perm, DEFAULT_RULES, none, TZ);
    expect(allowances(l)).toEqual([["MEAL", 1, 20.73], ["VEHICLE_CAR", 42, 41.16]]);
    const t = payTotals(l, 12);
    expect(t.gross).toBe(240 + 20.73 + 41.16);
    expect(t.ote).toBe(240);
    expect(t.hours).toBe(8); // allowance units aren't hours
  });

  it("doesn't pay a standing allowance twice when it's also claimed", () => {
    const s = { ...shift("a", "2026-11-11T09:00", "2026-11-11T17:00"), claims: [{ code: "FIRST_AID", qty: 1 }] };
    expect(allowances(calculatePay([s], { ...perm, allowances: ["FIRST_AID"] }, DEFAULT_RULES, none, TZ))).toEqual([["FIRST_AID", 1, 7.09]]);
  });

  it("ignores unknown codes and per-km allowances set as standing", () => {
    const s = shift("a", "2026-11-11T09:00", "2026-11-11T17:00");
    expect(allowances(calculatePay([s], { ...perm, allowances: ["NOPE", "VEHICLE_CAR"] }, DEFAULT_RULES, none, TZ))).toEqual([]);
  });

  it("normalises stored allowances", () => {
    const r = normaliseRules({ allowances: [{ code: "first aid", name: "First aid", amount: 8, unit: "SHIFT", weeklyCap: 40 }, { code: "X", name: "Bad", amount: -1, unit: "SHIFT" }, { code: "Y", name: "Bad unit", amount: 1, unit: "DAY" }] });
    expect(r.allowances).toEqual([{ code: "FIRST_AID", name: "First aid", amount: 8, unit: "SHIFT", weeklyCap: 40, superable: true }]);
    expect(normaliseRules({}).allowances).toHaveLength(12);
  });
});

describe("calculatePay — minimum engagement", () => {
  it("tops a short casual shift up to 4 hours at the casual ordinary rate", () => {
    const l = calculatePay([shift("a", "2026-11-11T09:00", "2026-11-11T12:00")], casual, DEFAULT_RULES, none, TZ);
    expect(byCat(l)).toEqual({ ORDINARY: 180, MIN_ENGAGEMENT: 60 });
    const top = l.find((x) => x.category === "MIN_ENGAGEMENT")!;
    expect(top.multiplier).toBe(1.25);
    expect(top.amount).toBe(37.5); // 1 h × $30 × 125%
    expect(top.superable).toBe(true);
  });
  it("doesn't apply to full-time staff, long enough shifts, or when switched off", () => {
    expect(byCat(calculatePay([shift("a", "2026-11-11T09:00", "2026-11-11T12:00")], perm, DEFAULT_RULES, none, TZ))).toEqual({ ORDINARY: 180 });
    expect(byCat(calculatePay([shift("a", "2026-11-11T09:00", "2026-11-11T13:00")], casual, DEFAULT_RULES, none, TZ))).toEqual({ ORDINARY: 240 });
    expect(byCat(calculatePay([shift("a", "2026-11-11T09:00", "2026-11-11T12:00")], casual, { ...DEFAULT_RULES, minEngagementCasual: 0 }, none, TZ))).toEqual({ ORDINARY: 180 });
  });
  it("counts paid time after the unpaid break", () => {
    const l = calculatePay([shift("a", "2026-11-11T09:00", "2026-11-11T13:00", 30)], casual, DEFAULT_RULES, none, TZ);
    expect(byCat(l)).toEqual({ ORDINARY: 210, MIN_ENGAGEMENT: 30 });
  });
});

describe("state public holidays", () => {
  const rules = normaliseRules({});
  const guard = { employmentType: "FULL_TIME" as const, baseRate: 30 };
  // Melbourne Cup 2026 is Tue 3 Nov, a VIC-only holiday.
  const shift = (state: string | null) => ({ id: "s", start: new Date("2026-11-02T22:00:00Z"), end: new Date("2026-11-03T06:00:00Z"), breakMins: 0, state });
  const hol = new Set(["2026-11-03@VIC"]);
  it("applies at a Victorian location", () => {
    expect(calculatePay([shift("VIC")], guard, rules, hol, "Australia/Melbourne").some((l) => l.category === "PUBLIC_HOLIDAY")).toBe(true);
  });
  it("doesn't apply in another state", () => {
    expect(calculatePay([shift("NSW")], guard, rules, hol, "Australia/Melbourne").some((l) => l.category === "PUBLIC_HOLIDAY")).toBe(false);
  });
  it("company-wide holidays apply everywhere", () => {
    expect(calculatePay([shift("NSW")], guard, rules, new Set(["2026-11-03"]), "Australia/Melbourne").some((l) => l.category === "PUBLIC_HOLIDAY")).toBe(true);
  });
  it("home state from timezone", () => {
    expect(stateFromTz("Australia/Brisbane")).toBe("QLD");
    expect(stateFromTz("Australia/Sydney")).toBe("NSW");
  });
});
