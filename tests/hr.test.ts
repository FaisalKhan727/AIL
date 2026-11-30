import { describe, expect, it } from "vitest";
import {
  DEFAULT_CHECKLISTS, DEFAULT_LEAVE, DOC_MAX_BYTES, NES_RATES,
  acknowledgementError, accruedHours, canAccessHr, checkUpload, checklistItemsFor, checklistProgress, csvCell,
  dueReminder, expiryState, leaveBalance, leaveTakenHours, legacyEmergencyContact, parseChecklists, parseHrAccess,
  parseLeaveSettings, parsePaperwork, paperworkFor, selectReminders, weekdaysBetween, type LeaveSettings,
} from "@/lib/hr";

const d = (s: string) => new Date(`${s}T00:00:00.000Z`);

describe("HR access", () => {
  const owner = { id: "o1", role: "OWNER" };
  const mgr = { id: "m1", role: "MANAGER" };
  const other = { id: "m2", role: "MANAGER" };

  it("defaults to owners and managers", () => {
    const a = parseHrAccess(null);
    expect(canAccessHr(owner, a)).toBe(true);
    expect(canAccessHr(mgr, a)).toBe(true);
  });

  it("restricted: owners plus the selected admins only", () => {
    const a = parseHrAccess(JSON.stringify({ restricted: true, adminIds: ["m1"] }));
    expect(canAccessHr(owner, a)).toBe(true);
    expect(canAccessHr(mgr, a)).toBe(true);
    expect(canAccessHr(other, a)).toBe(false);
  });

  it("an owner can never be locked out", () => {
    expect(canAccessHr(owner, { restricted: true, adminIds: [] })).toBe(true);
  });

  it("a damaged setting fails closed to owners only", () => {
    const a = parseHrAccess("{not json");
    expect(canAccessHr(owner, a)).toBe(true);
    expect(canAccessHr(mgr, a)).toBe(false);
  });

  it("unknown roles get nothing", () => {
    expect(canAccessHr({ id: "x", role: "GUARD" }, parseHrAccess(null))).toBe(false);
  });
});

describe("document upload validation", () => {
  const pdf = new TextEncoder().encode("%PDF-1.7\n1 0 obj\n<<>>\nendobj\n");
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
  const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46]);

  it("accepts PDFs and photos by their first bytes", () => {
    expect(checkUpload(pdf)).toEqual({ ok: true, mime: "application/pdf" });
    expect(checkUpload(png)).toEqual({ ok: true, mime: "image/png" });
    expect(checkUpload(jpeg)).toEqual({ ok: true, mime: "image/jpeg" });
  });

  it("refuses HTML or script renamed as a PDF, and GIFs", () => {
    expect(checkUpload(new TextEncoder().encode("<html><script>alert(1)</script></html>")).ok).toBe(false);
    expect(checkUpload(new TextEncoder().encode("GIF89a........")).ok).toBe(false);
    expect(checkUpload(new Uint8Array([0x50, 0x4b, 3, 4, 0, 0, 0, 0, 0])).ok).toBe(false); // docx/zip
  });

  it("refuses empty and over-10 MB files", () => {
    expect(checkUpload(new Uint8Array(0))).toEqual({ ok: false, error: "The file is empty." });
    const big = new Uint8Array(DOC_MAX_BYTES + 1);
    big.set(pdf);
    expect(checkUpload(big)).toEqual({ ok: false, error: "Files can be up to 10 MB." });
    const exact = new Uint8Array(DOC_MAX_BYTES);
    exact.set(pdf);
    expect(checkUpload(exact).ok).toBe(true);
  });
});

describe("acknowledgement", () => {
  const emp = { firstName: "Ava", lastName: "Nguyen" };
  const doc = { visibleToEmployee: true, requiresAcknowledgement: true, acknowledgedAt: null };

  it("takes the employee's full name, ignoring case and spacing", () => {
    expect(acknowledgementError(doc, "  ava   NGUYEN ", emp)).toBeNull();
  });

  it("refuses a different name", () => {
    expect(acknowledgementError(doc, "Ava", emp)).toMatch(/full name/);
  });

  it("is recorded once only", () => {
    expect(acknowledgementError({ ...doc, acknowledgedAt: new Date() }, "Ava Nguyen", emp)).toMatch(/already acknowledged/);
  });

  it("only for documents shared with the employee that ask for it", () => {
    expect(acknowledgementError({ ...doc, visibleToEmployee: false }, "Ava Nguyen", emp)).toMatch(/doesn't need/);
    expect(acknowledgementError({ ...doc, requiresAcknowledgement: false }, "Ava Nguyen", emp)).toMatch(/doesn't need/);
  });
});

describe("leave balances", () => {
  const on: LeaveSettings = { ...DEFAULT_LEAVE, enabled: true, accrueFromHours: true };
  const base = { settings: on, startDate: null, standardHours: 38, worked: [], requests: [] };

  it("NES rates: 4 weeks and 10 days a year for a 38-hour full-time week", () => {
    const year = Array.from({ length: 52 }, (_, i) => ({ date: new Date(Date.UTC(2026, 0, 5 + i * 7)), hours: 38 }));
    expect(accruedHours(year, NES_RATES.annual, 38)).toBeCloseTo(152, 1); // 4 × 38
    expect(accruedHours(year, NES_RATES.personal, 38)).toBeCloseTo(76, 1); // 10 × 7.6
  });

  it("casuals have no paid annual or personal leave", () => {
    const r = leaveBalance({ ...base, type: "ANNUAL", employmentType: "CASUAL", opening: { hours: 40, asAt: d("2026-01-01") }, worked: [{ date: d("2026-02-02"), hours: 38 }] });
    expect(r.applies).toBe(false);
    expect(r.balance).toBeNull();
  });

  it("part-time accrues pro rata on the hours they work", () => {
    const worked = Array.from({ length: 26 }, (_, i) => ({ date: new Date(Date.UTC(2026, 0, 5 + i * 7)), hours: 19 }));
    const r = leaveBalance({ ...base, type: "ANNUAL", employmentType: "PART_TIME", standardHours: 19, opening: { hours: 0, asAt: d("2026-01-01") }, worked });
    expect(r.accrued).toBeCloseTo(38, 1); // half a year of a half-time week: 2 weeks × 19 h
    expect(r.balance).toBeCloseTo(38, 1);
  });

  it("hours over the standard week don't accrue", () => {
    expect(accruedHours([{ date: d("2026-03-02"), hours: 30 }, { date: d("2026-03-04"), hours: 30 }], 0.5, 38)).toBe(19);
  });

  it("approved leave since the opening date is taken off, weekdays only", () => {
    const requests = [
      { type: "ANNUAL", status: "APPROVED", startDate: d("2026-03-06"), endDate: d("2026-03-10") }, // Fri–Tue: 3 weekdays
      { type: "ANNUAL", status: "PENDING", startDate: d("2026-04-01"), endDate: d("2026-04-01") },
      { type: "PERSONAL", status: "APPROVED", startDate: d("2026-03-12"), endDate: d("2026-03-12") },
      { type: "ANNUAL", status: "APPROVED", startDate: d("2025-12-01"), endDate: d("2025-12-01") }, // before the opening balance
    ];
    expect(weekdaysBetween(d("2026-03-06"), d("2026-03-10"))).toBe(3);
    expect(leaveTakenHours(requests, "ANNUAL", d("2026-01-01"), 7.6)).toBeCloseTo(22.8);
    const r = leaveBalance({ ...base, settings: { ...on, accrueFromHours: false }, type: "ANNUAL", employmentType: "FULL_TIME", opening: { hours: 100, asAt: d("2026-01-01") }, requests });
    expect(r.taken).toBeCloseTo(22.8);
    expect(r.balance).toBeCloseTo(77.2);
    expect(r.accrued).toBe(0);
  });

  it("without an opening balance or accrual there's nothing to show", () => {
    const r = leaveBalance({ ...base, settings: DEFAULT_LEAVE, type: "ANNUAL", employmentType: "FULL_TIME", opening: null, startDate: d("2026-01-01") });
    expect(r.known).toBe(false);
    expect(r.balance).toBeNull();
  });

  it("accrual can start from the start date", () => {
    const r = leaveBalance({ ...base, type: "PERSONAL", employmentType: "FULL_TIME", opening: null, startDate: d("2026-01-05"), worked: [{ date: d("2026-01-05"), hours: 38 }, { date: d("2025-12-29"), hours: 38 }] });
    expect(r.known).toBe(true);
    expect(r.balance).toBeCloseTo(38 * (2 / 52), 2);
  });

  it("settings fall back to the defaults when damaged", () => {
    expect(parseLeaveSettings("nope")).toEqual(DEFAULT_LEAVE);
    expect(parseLeaveSettings(JSON.stringify({ enabled: true }))).toEqual(DEFAULT_LEAVE);
  });
});

describe("expiry reminders", () => {
  const now = new Date("2026-06-01T03:00:00Z");
  const c = (id: string, expiry: string, last: number | null = null, active = true) => ({ id, kind: "DOCUMENT" as const, expiry: d(expiry), lastAlertDays: last, guardActive: active });

  it("sends the tightest threshold crossed, once", () => {
    expect(dueReminder(65, null)).toBeNull();
    expect(dueReminder(60, null)).toBe(60);
    expect(dueReminder(10, null)).toBe(14);
    expect(dueReminder(10, 14)).toBeNull();
    expect(dueReminder(10, 30)).toBe(14);
    expect(dueReminder(0, 14)).toBe(0);
    expect(dueReminder(-3, null)).toBe(0);
    expect(dueReminder(-30, null)).toBeNull();
  });

  it("selects only active employees' records that are due", () => {
    const picked = selectReminders([
      c("visa-30", "2026-07-01"), // 30 days
      c("doc-90", "2026-08-30"), // too far
      c("doc-sent", "2026-06-10", 14), // 9 days, 14 already sent
      c("doc-inactive", "2026-06-05", null, false),
      c("doc-today", "2026-06-01", 14),
    ], now);
    expect(picked.map((p) => [p.id, p.threshold, p.daysLeft])).toEqual([["visa-30", 30, 30], ["doc-today", 0, 0]]);
  });

  it("expiry state for lists", () => {
    expect(expiryState("2026-05-31", now)).toBe("EXPIRED");
    expect(expiryState("2026-06-20", now)).toBe("EXPIRING");
    expect(expiryState("2026-09-01", now)).toBe("CURRENT");
    expect(expiryState(null, now)).toBeNull();
  });
});

describe("emergency contact migration", () => {
  it("keeps a contact with a name or a phone, losing nothing", () => {
    expect(legacyEmergencyContact({ emergencyName: " Sam Lee ", emergencyPhone: "0400 000 000", emergencyRelation: "Brother" }))
      .toEqual({ name: "Sam Lee", relationship: "Brother", phone: "0400 000 000", position: 0 });
    expect(legacyEmergencyContact({ emergencyName: null, emergencyPhone: "0400 111 222", emergencyRelation: null }))
      .toEqual({ name: "Emergency contact", relationship: null, phone: "0400 111 222", position: 0 });
    expect(legacyEmergencyContact({ emergencyName: "Jo", emergencyPhone: null, emergencyRelation: " " }))
      .toEqual({ name: "Jo", relationship: null, phone: "", position: 0 });
  });

  it("skips records with nothing in them", () => {
    expect(legacyEmergencyContact({ emergencyName: null, emergencyPhone: null, emergencyRelation: "Mother" })).toBeNull();
    expect(legacyEmergencyContact({ emergencyName: "  ", emergencyPhone: "", emergencyRelation: null })).toBeNull();
  });
});

describe("checklists and paperwork", () => {
  it("casual-only items are left out for permanent staff", () => {
    const ft = checklistItemsFor(DEFAULT_CHECKLISTS.ONBOARDING, "FULL_TIME", d("2026-03-02"));
    const cas = checklistItemsFor(DEFAULT_CHECKLISTS.ONBOARDING, "CASUAL", d("2026-03-02"));
    expect(ft.find((i) => i.key === "CEIS")).toBeUndefined();
    expect(cas.find((i) => i.key === "CEIS")).toBeDefined();
    expect(cas.find((i) => i.key === "SUPER_CHOICE")?.dueAt?.toISOString().slice(0, 10)).toBe("2026-03-09");
    expect(paperworkFor("FULL_TIME").some((p) => p.key === "CEIS")).toBe(false);
    expect(paperworkFor("CASUAL").some((p) => p.key === "CEIS")).toBe(true);
  });

  it("progress counts done and overdue items", () => {
    const now = new Date("2026-03-20T00:00:00Z");
    expect(checklistProgress([
      { completedAt: new Date(), dueAt: d("2026-03-01") },
      { completedAt: null, dueAt: d("2026-03-10") },
      { completedAt: null, dueAt: d("2026-04-10") },
      { completedAt: null, dueAt: null },
    ], now)).toEqual({ done: 1, total: 4, overdue: 1, complete: false });
  });

  it("damaged templates fall back to the defaults; duplicate keys are refused", () => {
    expect(parseChecklists("[]")).toEqual(DEFAULT_CHECKLISTS);
    expect(parseChecklists(JSON.stringify({ ONBOARDING: [{ key: "A1", label: "One", dueDays: 1 }, { key: "A1", label: "Two", dueDays: 1 }], OFFBOARDING: [] }))).toEqual(DEFAULT_CHECKLISTS);
    const custom = { ONBOARDING: [{ key: "A1", label: "One", dueDays: null }], OFFBOARDING: [] };
    expect(parseChecklists(JSON.stringify(custom))).toEqual(custom);
  });

  it("paperwork keeps only known items with valid dates, never numbers", () => {
    expect(parsePaperwork({ TFN_DECLARATION: { at: "2026-03-01", by: "Kim" }, TFN: { at: "123456789" }, BANK_DETAILS: { at: "yesterday" } }))
      .toEqual({ TFN_DECLARATION: { at: "2026-03-01", by: "Kim" } });
  });

  it("CSV cells neutralise formulas", () => {
    expect(csvCell("=HYPERLINK(1)")).toBe(`"'=HYPERLINK(1)"`);
    expect(csvCell('Say "hi"')).toBe(`"Say ""hi"""`);
  });
});
