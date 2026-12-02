import { describe, expect, it } from "vitest";
import { fromZonedTime } from "date-fns-tz";
import {
  SECTION_KEYS, SECTION_PRESETS, acceptanceMode, approvable, approvalStale, autoApproveAt, autoApproveCutoff, billableForClient, clientLicence,
  clientLicenceStatus, effectiveApproval, effectiveSections, guardLabeller, guardLicenceBadge, lastWeekMonday, mondayOf, nextApproval, parseSections,
  proposedTimes, sectionForPath, validatePortalSetting, weekBounds, weekStartOf,
} from "@/lib/client-timesheets";

const TZ = "Australia/Melbourne";
const PERTH = "Australia/Perth";
const at = (local: string, tz = TZ) => fromZonedTime(local, tz);

describe("portal sections", () => {
  it("defaults to every section, including the new ones", () => {
    expect(effectiveSections(undefined)).toEqual(SECTION_KEYS);
    expect(SECTION_KEYS).toEqual(expect.arrayContaining(["guards", "licences", "timesheets", "roster", "attendance", "incidents", "invoices", "requests"]));
  });
  it("the owner's preset is guards, licences and timesheets only", () => {
    const p = SECTION_PRESETS.find((x) => x.label === "Guards, licences and timesheets only")!;
    expect(p.sections.sort()).toEqual(["guards", "licences", "timesheets"]);
    expect(effectiveSections(JSON.stringify(p.sections))).toEqual(["guards", "timesheets", "licences"]);
  });
  it("a client's own list wins over the company's, and an empty list hides everything", () => {
    expect(effectiveSections(JSON.stringify(["roster"]), JSON.stringify(["licences"]))).toEqual(["licences"]);
    expect(effectiveSections(JSON.stringify(["roster"]), null)).toEqual(["roster"]);
    expect(effectiveSections("[]")).toEqual([]);
  });
  it("ignores junk and unknown keys", () => {
    expect(parseSections("not json")).toBeNull();
    expect(parseSections('{"a":1}')).toBeNull();
    expect(parseSections('["roster","hacks",3]')).toEqual(["roster"]);
    expect(effectiveSections("garbage")).toEqual(SECTION_KEYS);
  });
  it("validates the settings", () => {
    expect(validatePortalSetting("client_portal_sections", '["guards"]')).toBeNull();
    expect(validatePortalSetting("client_portal_sections", '["guards","nope"]')).toMatch(/Unknown/);
    expect(validatePortalSetting("client_portal_sections", "x")).toMatch(/list/);
    expect(validatePortalSetting("client_portal_show_licence_numbers", "maybe")).toMatch(/on or off/);
    expect(validatePortalSetting("client_timesheet_auto_approve_days", "7")).toBeNull();
    expect(validatePortalSetting("client_timesheet_auto_approve_days", "-1")).not.toBeNull();
    expect(validatePortalSetting("client_timesheet_auto_approve_days", "61")).not.toBeNull();
    expect(validatePortalSetting("invoice_requires_client_approval", "true")).toBeNull();
    expect(validatePortalSetting("company_name", "anything")).toBeNull();
  });
  it("maps pages to sections; overview and security belong to none", () => {
    expect(sectionForPath("/client")).toBeNull();
    expect(sectionForPath("/client/security")).toBeNull();
    expect(sectionForPath("/client/timesheets")).toBe("timesheets");
    expect(sectionForPath("/client/roster")).toBe("roster");
    expect(sectionForPath("/client/rosterx")).toBeNull();
  });
});

describe("licences as a client sees them", () => {
  const now = new Date("2026-12-02T00:00:00Z");
  const base = { id: "l1", guardId: "g1", type: "SECURITY_1A", number: "123456", state: "VIC", expiryDate: new Date("2027-06-30T00:00:00Z"), verification: "VERIFIED", verifyMethod: "REGISTER", verifiedAt: new Date("2026-11-01T00:00:00Z") };
  it("hides the number by default and shows it only when the company turns it on", () => {
    expect(clientLicence(base, "Guard 1", { showNumbers: false, now })!.number).toBeNull();
    expect(clientLicence(base, "Guard 1", { showNumbers: true, now })!.number).toBe("123456");
  });
  it("never includes documents, notes or the verifier's name", () => {
    const out = clientLicence({ ...base, verifyNote: "secret", verifiedBy: "Alex Admin", document: { data: "x" } } as typeof base, "Guard 1", { showNumbers: false, now })!;
    expect(Object.keys(out).sort()).toEqual(["expiryDate", "guard", "id", "number", "security", "state", "status", "type", "typeLabel", "verified", "verifiedAt", "verifiedBy"].sort());
    expect(JSON.stringify(out)).not.toMatch(/secret|Alex|document/);
  });
  it("uses the short type name, and says how it was verified", () => {
    const out = clientLicence(base, "Guard 1", { showNumbers: false, now })!;
    expect(out.type).toBe("Unarmed Guard");
    expect(out.verifiedBy).toBe("REGISTER");
    expect(clientLicence({ ...base, verifyMethod: "MANUAL" }, "G", { showNumbers: false, now })!.verifiedBy).toBe("MANUAL");
    expect(clientLicence({ ...base, verification: "UNVERIFIED" }, "G", { showNumbers: false, now })).toMatchObject({ verified: false, verifiedBy: null, verifiedAt: null });
  });
  it("leaves out rejected credentials and personal records", () => {
    expect(clientLicence({ ...base, verification: "REJECTED" }, "G", { showNumbers: true, now })).toBeNull();
    expect(clientLicence({ ...base, type: "DRIVERS" }, "G", { showNumbers: true, now })).toBeNull();
    expect(clientLicence({ ...base, type: "POLICE_CHECK" }, "G", { showNumbers: true, now })).toBeNull();
  });
  it("valid, expiring within 60 days, expired", () => {
    expect(clientLicenceStatus(new Date("2027-06-30T00:00:00Z"), now)).toBe("VALID");
    expect(clientLicenceStatus(new Date("2027-01-15T00:00:00Z"), now)).toBe("EXPIRING");
    expect(clientLicenceStatus(new Date("2026-12-02T00:00:00Z"), now)).toBe("EXPIRING"); // good through the day
    expect(clientLicenceStatus(new Date("2026-12-01T00:00:00Z"), now)).toBe("EXPIRED");
    expect(clientLicenceStatus(null, now)).toBe("VALID");
  });
  it("one badge per guard on duty", () => {
    expect(guardLicenceBadge([], now)).toBe("NONE");
    expect(guardLicenceBadge([{ type: "FIRST_AID", expiryDate: null, verification: "VERIFIED" }], now)).toBe("NONE");
    expect(guardLicenceBadge([base], now)).toBe("VERIFIED");
    expect(guardLicenceBadge([{ ...base, expiryDate: new Date("2027-01-10T00:00:00Z") }], now)).toBe("EXPIRING");
    expect(guardLicenceBadge([{ ...base, verification: "UNVERIFIED" }], now)).toBe("UNVERIFIED");
    expect(guardLicenceBadge([{ ...base, expiryDate: new Date("2026-01-01T00:00:00Z") }], now)).toBe("EXPIRED");
  });
  it("numbers guards when names are hidden, consistently on a page", () => {
    const l = guardLabeller(false);
    expect(l("a", { firstName: "Ann", lastName: "X" })).toBe("Guard 1");
    expect(l("b", { firstName: "Bob", lastName: "Y" })).toBe("Guard 2");
    expect(l("a", { firstName: "Ann", lastName: "X" })).toBe("Guard 1");
    expect(guardLabeller(true)("a", { firstName: "Ann", lastName: "X" })).toBe("Ann X");
    expect(l(null, null)).toBeNull();
  });
});

describe("client approval state machine", () => {
  const worked = { workedStart: new Date("2026-11-24T21:00:00Z"), workedEnd: new Date("2026-11-25T05:00:00Z"), breakMins: 30 };
  const approvedRow = { status: "APPROVED", approvedStart: worked.workedStart, approvedEnd: worked.workedEnd, approvedBreakMins: 30 };
  it("moves PENDING → APPROVED, refuses doubles and approving a queried shift", () => {
    expect(nextApproval("PENDING", "approve")).toEqual({ status: "APPROVED" });
    expect(nextApproval("APPROVED", "approve")).toHaveProperty("error");
    expect(nextApproval("APPROVED_AUTO", "approve")).toHaveProperty("error");
    expect(nextApproval("QUERIED", "approve")).toHaveProperty("error");
  });
  it("a query can be raised on a waiting or approved shift, once", () => {
    expect(nextApproval("PENDING", "query")).toEqual({ status: "QUERIED" });
    expect(nextApproval("APPROVED", "query")).toEqual({ status: "QUERIED" });
    expect(nextApproval("QUERIED", "query")).toHaveProperty("error");
  });
  it("deciding or withdrawing a query goes back to waiting", () => {
    expect(nextApproval("QUERIED", "decide")).toEqual({ status: "PENDING" });
    expect(nextApproval("QUERIED", "withdraw")).toEqual({ status: "PENDING" });
    expect(nextApproval("PENDING", "withdraw")).toHaveProperty("error");
  });
  it("auto-approval only touches waiting shifts", () => {
    expect(nextApproval("PENDING", "auto")).toEqual({ status: "APPROVED_AUTO" });
    expect(nextApproval("QUERIED", "auto")).toHaveProperty("error");
  });
  it("changing the worked times after approval resets it to PENDING", () => {
    expect(effectiveApproval(approvedRow, worked)).toBe("APPROVED");
    expect(approvalStale(approvedRow, worked)).toBe(false);
    expect(effectiveApproval(approvedRow, { ...worked, workedEnd: new Date("2026-11-25T04:00:00Z") })).toBe("PENDING");
    expect(effectiveApproval(approvedRow, { ...worked, breakMins: 0 })).toBe("PENDING");
    expect(effectiveApproval({ ...approvedRow, status: "APPROVED_AUTO" }, { ...worked, workedStart: null })).toBe("PENDING");
    expect(effectiveApproval(null, worked)).toBe("PENDING");
    expect(effectiveApproval({ ...approvedRow, status: "QUERIED" }, { ...worked, breakMins: 0 })).toBe("QUERIED");
    expect(nextApproval("APPROVED", "reset")).toEqual({ status: "PENDING" });
  });
  it("only finished, worked shifts can be approved", () => {
    const now = new Date("2026-12-02T00:00:00Z");
    const s = { guardId: "g", status: "CONFIRMED", endAt: new Date("2026-11-25T05:00:00Z"), clockInAt: new Date("2026-11-24T21:00:00Z"), clockOutAt: new Date("2026-11-25T05:00:00Z"), tsStatus: "PENDING", ...worked };
    expect(approvable(s, now)).toBe(true);
    expect(approvable({ ...s, clockOutAt: null }, now)).toBe(false); // still clocked in
    expect(approvable({ ...s, clockInAt: null, clockOutAt: null }, now)).toBe(false); // never worked
    expect(approvable({ ...s, clockInAt: null, clockOutAt: null, status: "WORKED" }, now)).toBe(true);
    expect(approvable({ ...s, status: "NO_SHOW" }, now)).toBe(false);
    expect(approvable({ ...s, guardId: null }, now)).toBe(false);
    expect(approvable({ ...s, endAt: new Date("2026-12-03T00:00:00Z") }, now)).toBe(false);
  });
});

describe("weeks and auto-approval in the company's timezone", () => {
  it("finds the local Monday", () => {
    expect(mondayOf("2026-11-29")).toBe("2026-11-23"); // Sunday
    expect(mondayOf("2026-11-23")).toBe("2026-11-23");
    expect(mondayOf("2026-11-25")).toBe("2026-11-23");
    // 23:30 Sunday in Melbourne is still that week, though it's Sunday 12:30 UTC.
    expect(weekStartOf(at("2026-11-29T23:30:00"), TZ)).toBe("2026-11-23");
    // 00:30 Monday in Melbourne is the next week, though it's still Sunday in UTC.
    expect(weekStartOf(at("2026-11-30T00:30:00"), TZ)).toBe("2026-11-30");
  });
  it("week bounds are local midnights", () => {
    const b = weekBounds("2026-11-23", TZ);
    expect(b.from.toISOString()).toBe("2026-11-22T13:00:00.000Z"); // AEDT +11
    expect(b.to.toISOString()).toBe("2026-11-29T13:00:00.000Z");
    expect(b.sunday).toBe("2026-11-29");
  });
  it("last week by default", () => {
    expect(lastWeekMonday(TZ, at("2026-12-02T09:00:00"))).toBe("2026-11-23");
    expect(lastWeekMonday(TZ, at("2026-11-30T00:10:00"))).toBe("2026-11-23");
    expect(lastWeekMonday(TZ, at("2026-11-29T23:50:00"))).toBe("2026-11-16");
  });
  it("auto-approves N days after the week ends, at local midnight", () => {
    // A shift on Wed 25 Nov: week ends Sun 29 Nov, so 7 days later is local midnight starting Mon 7 Dec.
    expect(autoApproveAt(at("2026-11-25T08:00:00"), TZ, 7)!.toISOString()).toBe(at("2026-12-07T00:00:00").toISOString());
    expect(autoApproveAt(at("2026-11-25T08:00:00"), TZ, 0)).toBeNull();
    // A Sunday-night shift in Perth belongs to that week, not the next.
    expect(autoApproveAt(at("2026-11-29T22:00:00", PERTH), PERTH, 1)!.toISOString()).toBe(at("2026-12-01T00:00:00", PERTH).toISOString());
  });
  it("the cutoff includes exactly the weeks that are due", () => {
    const shift = at("2026-11-25T08:00:00");
    const due = (now: Date) => shift < autoApproveCutoff(TZ, 7, now)!;
    expect(due(at("2026-12-06T23:59:00"))).toBe(false);
    expect(due(at("2026-12-07T00:00:00"))).toBe(true);
    // Consistent with autoApproveAt for every hour around the boundary.
    for (let h = -30; h <= 30; h++) {
      const now = new Date(at("2026-12-07T00:00:00").getTime() + h * 3_600_000);
      expect(due(now)).toBe(now >= autoApproveAt(shift, TZ, 7)!);
    }
    expect(autoApproveCutoff(TZ, 0)).toBeNull();
  });
  it("is in the company's timezone, not UTC", () => {
    // Monday 7 Dec 00:00 in Melbourne is still Sunday in UTC: due in Melbourne already.
    const shift = at("2026-11-25T08:00:00");
    const now = at("2026-12-07T00:30:00");
    expect(now.getUTCDay()).toBe(0);
    expect(shift < autoApproveCutoff(TZ, 7, now)!).toBe(true);
    expect(shift < autoApproveCutoff("UTC", 7, now)!).toBe(false);
  });
});

describe("hours queries and invoicing", () => {
  it("acceptance is refused once invoiced; billing only once paid", () => {
    expect(acceptanceMode({ payRunId: null, invoiceId: null })).toBe("TIMESHEET");
    expect(acceptanceMode({ payRunId: "pr", invoiceId: null })).toBe("BILLING_ONLY");
    expect(acceptanceMode({ payRunId: "pr", invoiceId: "inv" })).toBe("LOCKED");
    expect(acceptanceMode({ payRunId: null, invoiceId: "inv" })).toBe("LOCKED");
  });
  it("proposed times fill in what the client left unchanged", () => {
    const cur = { start: new Date("2026-11-24T21:00:00Z"), end: new Date("2026-11-25T05:00:00Z"), breakMins: 30 };
    expect(proposedTimes({ proposedStart: null, proposedEnd: new Date("2026-11-25T04:00:00Z"), proposedBreakMins: null }, cur)).toEqual({ start: cur.start, end: new Date("2026-11-25T04:00:00Z"), breakMins: 30 });
    expect(proposedTimes({ proposedStart: null, proposedEnd: null, proposedBreakMins: 0 }, cur).breakMins).toBe(0);
  });
  it("invoice filter: open queries always hold; approval only when required", () => {
    const worked = { workedStart: new Date("2026-11-24T21:00:00Z"), workedEnd: new Date("2026-11-25T05:00:00Z"), breakMins: 30 };
    const approved = { status: "APPROVED", approvedStart: worked.workedStart, approvedEnd: worked.workedEnd, approvedBreakMins: 30 };
    expect(billableForClient({ ...worked, openQueries: 0, approval: null }, false)).toBe("OK");
    expect(billableForClient({ ...worked, openQueries: 1, approval: approved }, false)).toBe("QUERIED");
    expect(billableForClient({ ...worked, openQueries: 0, approval: null }, true)).toBe("AWAITING_CLIENT");
    expect(billableForClient({ ...worked, openQueries: 0, approval: approved }, true)).toBe("OK");
    expect(billableForClient({ ...worked, openQueries: 0, approval: { ...approved, status: "APPROVED_AUTO" } }, true)).toBe("OK");
    expect(billableForClient({ ...worked, openQueries: 0, approval: { ...approved, status: "QUERIED" } }, true)).toBe("AWAITING_CLIENT");
    // Approved, then the times changed: waiting on the client again.
    expect(billableForClient({ ...worked, breakMins: 0, openQueries: 0, approval: approved }, true)).toBe("AWAITING_CLIENT");
  });
});
