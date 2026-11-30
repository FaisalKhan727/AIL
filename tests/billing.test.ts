import { describe, expect, it } from "vitest";
import { fromZonedTime } from "date-fns-tz";
import {
  docLabel, logoError, nextNumber, normaliseTemplate, priceShift, quoteDisplayStatus, quoteTotals, rateTypeFor, ratesFromQuote,
  splitBillable, staticGuardLines, validAbn, type BillableShift, type SiteRates,
} from "@/lib/billing";

const TZ = "Australia/Melbourne";
const at = (local: string) => fromZonedTime(local, TZ);
const sh = (start: string, end: string, breakMins = 0) => ({ start: at(start), end: at(end), breakMins });
const none = new Set<string>();
// Test fixtures only; the app never invents rates.
const FULL: SiteRates = { base: 50, saturday: 60, sunday: 70, publicHoliday: 90, night: 55 };
const BASE_ONLY: SiteRates = { base: 50 };
const byType = (parts: { rateType: string; minutes: number }[]) => Object.fromEntries(parts.map((p) => [p.rateType, p.minutes]));

// 2026-11-11 is a Wednesday, 2026-11-13 a Friday, 2026-11-14 a Saturday, 2026-11-15 a Sunday.
describe("rate selection", () => {
  it("bills a weekday day shift at the base rate", () => {
    const p = priceShift(sh("2026-11-11T08:00", "2026-11-11T16:00"), FULL, none, TZ);
    expect(p).toEqual([{ rateType: "ORDINARY", minutes: 480, hours: 8, rate: 50, amount: 400 }]);
  });

  it("splits a weekday shift into the night window (18:00–06:00)", () => {
    const p = priceShift(sh("2026-11-11T14:00", "2026-11-11T22:00"), FULL, none, TZ);
    expect(byType(p)).toEqual({ ORDINARY: 240, NIGHT: 240 });
    expect(p.reduce((n, x) => n + x.amount, 0)).toBe(4 * 50 + 4 * 55);
  });

  it("splits Friday night into Saturday at midnight", () => {
    const p = priceShift(sh("2026-11-13T22:00", "2026-11-14T06:00"), FULL, none, TZ);
    expect(byType(p)).toEqual({ NIGHT: 120, SATURDAY: 360 });
  });

  it("bills Saturday into Sunday at each day's rate", () => {
    const p = priceShift(sh("2026-11-14T20:00", "2026-11-15T04:00"), FULL, none, TZ);
    expect(byType(p)).toEqual({ SATURDAY: 240, SUNDAY: 240 });
  });

  it("public holiday wins over the weekday and night", () => {
    const hol = new Set(["2026-11-11"]);
    const p = priceShift(sh("2026-11-11T18:00", "2026-11-12T02:00"), FULL, hol, TZ);
    expect(byType(p)).toEqual({ PUBLIC_HOLIDAY: 360, NIGHT: 120 });
  });

  it("falls back to the base rate when no penalty rates are set", () => {
    const p = priceShift(sh("2026-11-14T20:00", "2026-11-15T04:00"), BASE_ONLY, new Set(["2026-11-15"]), TZ);
    expect(p).toEqual([{ rateType: "ORDINARY", minutes: 480, hours: 8, rate: 50, amount: 400 }]);
  });

  it("falls back to the next applicable rate that is set", () => {
    // Public holiday on a Sunday, no holiday rate: Sunday rate.
    expect(rateTypeFor({ holiday: true, dow: 0, night: false }, { base: 50, sunday: 70 })).toBe("SUNDAY");
    // Saturday night, no Saturday rate: night rate.
    expect(rateTypeFor({ holiday: false, dow: 6, night: true }, { base: 50, night: 55 })).toBe("NIGHT");
    // Saturday day, no Saturday rate: base.
    expect(rateTypeFor({ holiday: false, dow: 6, night: false }, { base: 50, night: 55 })).toBe("ORDINARY");
  });

  it("uses a custom night window", () => {
    const p = priceShift(sh("2026-11-11T19:00", "2026-11-11T23:00"), FULL, none, TZ, { start: "22:00", end: "06:00" });
    expect(byType(p)).toEqual({ ORDINARY: 180, NIGHT: 60 });
  });

  it("takes the unpaid break out pro rata", () => {
    const parts = splitBillable(sh("2026-11-11T14:00", "2026-11-11T22:00", 30), FULL, none, TZ);
    expect(parts.reduce((n, x) => n + x.minutes, 0)).toBe(450);
    expect(byType(parts)).toEqual({ ORDINARY: 225, NIGHT: 225 });
  });

  it("bills nothing for a site with no base rate", () => {
    expect(priceShift(sh("2026-11-11T08:00", "2026-11-11T16:00"), { base: null, night: 55 }, none, TZ)).toEqual([]);
  });
});

const bs = (id: string, date: string, site: string, start: string, end: string, rates: SiteRates = FULL): BillableShift => {
  const parts = priceShift(sh(`${date}T${start}`, end < start ? `${nextDay(date)}T${end}` : `${date}T${end}`), rates, none, TZ);
  return { id, date, startTime: start, endTime: end, siteName: site, guardName: `Guard ${id}`, role: null, parts, hours: parts.reduce((n, p) => n + p.hours, 0), amount: parts.reduce((n, p) => n + p.amount, 0) };
};
function nextDay(d: string) { const x = new Date(`${d}T12:00:00Z`); x.setUTCDate(x.getUTCDate() + 1); return x.toISOString().slice(0, 10); }

describe("static guarding lines", () => {
  const shifts = [
    bs("a", "2026-11-11", "Dock", "08:00", "16:00"),
    bs("b", "2026-11-12", "Dock", "08:00", "16:00"),
    bs("c", "2026-11-13", "Dock", "22:00", "06:00"),
    bs("d", "2026-11-12", "Gate", "08:00", "12:00"),
    bs("e", "2026-11-17", "Dock", "08:00", "16:00"), // next week
  ];

  it("one line per shift and rate type", () => {
    const lines = staticGuardLines(shifts, "PER_SHIFT");
    expect(lines).toHaveLength(6); // shift c is night + Saturday
    expect(lines.filter((l) => l.shiftId === "c").map((l) => [l.rateType, l.quantity, l.unitPrice])).toEqual([["NIGHT", 2, 55], ["SATURDAY", 6, 60]]);
    expect(lines[0]).toMatchObject({ serviceDate: "2026-11-11", siteName: "Dock", guardName: "Guard a", startTime: "08:00", endTime: "16:00", quantity: 8, unitPrice: 50 });
  });

  it("summarises per site, rate type and week", () => {
    const lines = staticGuardLines(shifts, "WEEKLY_SUMMARY");
    const key = (l: { serviceDate: string | null; siteName: string | null; rateType: string | null }) => `${l.serviceDate}|${l.siteName}|${l.rateType}`;
    expect(Object.fromEntries(lines.map((l) => [key(l), l.quantity]))).toEqual({
      "2026-11-09|Dock|ORDINARY": 16,
      "2026-11-09|Dock|NIGHT": 2,
      "2026-11-09|Dock|SATURDAY": 6,
      "2026-11-09|Gate|ORDINARY": 4,
      "2026-11-16|Dock|ORDINARY": 8,
    });
    expect(lines.every((l) => l.shiftId === null && l.guardName === null)).toBe(true);
    // Totals match the per-shift detail.
    const total = (ls: { quantity: number; unitPrice: number }[]) => ls.reduce((n, l) => n + l.quantity * l.unitPrice, 0);
    expect(total(lines)).toBeCloseTo(total(staticGuardLines(shifts, "PER_SHIFT")), 2);
    expect(lines[0].description).toContain("week commencing 09/11/2026");
  });
});

describe("numbering", () => {
  it("continues from the last number used", () => {
    expect(nextNumber(1041, null)).toBe(1042);
    expect(nextNumber(null, null)).toBe(1001);
  });
  it("jumps to a higher configured next number but never goes back", () => {
    expect(nextNumber(1041, 5000)).toBe(5000);
    expect(nextNumber(1041, 900)).toBe(1042);
    expect(nextNumber(null, 200, 1000)).toBe(1001);
  });
  it("labels with the prefix", () => {
    expect(docLabel("INV", 1042)).toBe("INV-1042");
    expect(docLabel("Q", 7)).toBe("Q-0007");
    expect(docLabel("", 1042)).toBe("1042");
  });
});

describe("quotes", () => {
  const lines = [
    { description: "Static guard, weekday day, per hour", quantity: 40, unit: "hour", rate: 50, rateType: "ORDINARY" },
    { description: "Static guard, Saturday, per hour", quantity: 8, unit: "hour", rate: 60, rateType: "SATURDAY" },
    { description: "Site induction", quantity: 1, unit: "each", rate: 120.55, rateType: null },
  ];
  it("totals ex and inc GST", () => {
    const t = quoteTotals(lines, 10);
    expect(t.subtotal).toBe(2000 + 480 + 120.55);
    expect(t.gst).toBe(260.06);
    expect(t.total).toBe(2860.61);
    expect(t.weekly).toBeNull();
  });
  it("estimates a weekly cost from the base hourly rate", () => {
    expect(quoteTotals(lines, 10, 42).weekly).toEqual({ hours: 42, rate: 50, subtotal: 2100, gst: 210, total: 2310 });
  });
  it("reads as expired after the valid-until day", () => {
    expect(quoteDisplayStatus({ status: "SENT", validUntil: "2026-11-30" }, "2026-11-30")).toBe("SENT");
    expect(quoteDisplayStatus({ status: "SENT", validUntil: "2026-11-30" }, "2026-12-01")).toBe("EXPIRED");
    expect(quoteDisplayStatus({ status: "ACCEPTED", validUntil: "2026-11-30" }, "2026-12-09")).toBe("ACCEPTED");
  });
  it("takes bill rates from the first hourly line of each type", () => {
    expect(ratesFromQuote([...lines, { description: "x", quantity: 1, unit: "hour", rate: 99, rateType: "ORDINARY" }, { description: "y", quantity: 1, unit: "shift", rate: 300, rateType: "SUNDAY" }]))
      .toEqual({ ORDINARY: 50, SATURDAY: 60 });
  });
});

describe("template and profile", () => {
  it("normalises bad template values to defaults", () => {
    const t = normaliseTemplate({ accent: "red", columns: { guard: false, rate: "no" }, invoicePrefix: "TOO-LONG-PREFIX", nightStart: "25:00" });
    expect(t.accent).toBe("#1e293b");
    expect(t.columns.guard).toBe(false);
    expect(t.columns.rate).toBe(true);
    expect(t.invoicePrefix).toBe("INV");
    expect(t.nightStart).toBe("18:00");
  });
  it("validates ABNs with the checksum", () => {
    expect(validAbn("51 824 753 556")).toBe(true);
    expect(validAbn("51 824 753 557")).toBe(false);
    expect(validAbn("1234")).toBe(false);
  });
  it("accepts only small real images as logos", () => {
    const png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
    expect(logoError(png)).toBeNull();
    expect(logoError("data:image/svg+xml;base64,PHN2Zz4=")).toMatch(/PNG, JPEG or WebP/);
    expect(logoError(png.replace("image/png", "image/jpeg"))).toMatch(/isn't the image type/);
    expect(logoError(`data:image/png;base64,iVBORw0KGgo${"A".repeat(300_000)}`)).toMatch(/under 200 KB/);
  });
});
