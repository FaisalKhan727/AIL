import { describe, expect, it } from "vitest";
import { DEFAULT_ALLOWANCES } from "@/lib/payroll";
import { checkStaffRows, mapHeaders, parseDate, templateRows } from "@/lib/staff-import";
import { TRAINING_LIBRARY } from "@/lib/training-library";

describe("mapHeaders", () => {
  it("recognises our labels, old camelCase names and other systems' names", () => {
    const { map, missing, ignored } = mapHeaders(["First name", "Surname", "Phone", "payRate", "Employee ID", "Shoe size"]);
    expect(Object.values(map).sort()).toEqual(["firstName", "lastName", "payRate", "payrollRef", "phone"]);
    expect(missing).toEqual([]);
    expect(ignored).toEqual(["Shoe size"]);
  });
  it("reports required columns that are missing", () => {
    expect(mapHeaders(["First name", "Email"]).missing).toEqual(["Last name", "Mobile"]);
  });
});

describe("parseDate", () => {
  it("reads Australian, ISO and Excel dates", () => {
    expect(parseDate("31/12/2027")).toBe("2027-12-31");
    expect(parseDate("1/7/27")).toBe("2027-07-01");
    expect(parseDate("2027-12-31")).toBe("2027-12-31");
    expect(parseDate("46752")).toBe("2027-12-31");
    expect(parseDate("31/02/2027")).toBeNull();
    expect(parseDate("next year")).toBeNull();
  });
});

describe("checkStaffRows", () => {
  const [header, ...examples] = templateRows();
  const records = examples.map((r) => Object.fromEntries(header.map((h, i) => [h, r[i]])));
  const { map } = mapHeaders(header);

  it("accepts the template's example rows", () => {
    const rows = checkStaffRows(records, map, DEFAULT_ALLOWANCES);
    expect(rows.map((r) => r.errors)).toEqual([[], []]);
    expect(rows[0].data).toMatchObject({ phone: "+61412345678", employmentType: "CASUAL", payRate: 28.42, licenceExpiry: "2027-12-31", allowances: ["FIRST_AID"], permanentNight: false });
    expect(rows[1].data).toMatchObject({ employmentType: "FULL_TIME", permanentNight: true, email: null });
  });

  it("explains each problem and flags duplicate mobiles", () => {
    const bad = [
      { ...records[0], Mobile: "12345", Employment: "Contractor", "Base pay rate": "lots", "Licence expiry": "soon", Allowances: "Meal; Teleporting" },
      { ...records[1], Mobile: "+61423456789" },
      { ...records[1] },
    ];
    const rows = checkStaffRows(bad, map, DEFAULT_ALLOWANCES);
    expect(rows[0].errors).toEqual([
      'Mobile "12345" isn\'t a valid number (use 04xx xxx xxx or +61…)',
      'Employment "Contractor" should be Casual, Part-time or Full-time',
      'Pay rate "lots" isn\'t a valid hourly rate',
      'Licence expiry "soon" isn\'t a date (use dd/mm/yyyy)',
      "Meal allowance is claimed on timesheets, not set on staff",
      'Unknown allowance "Teleporting"',
    ]);
    expect(rows[1].errors).toEqual([]);
    expect(rows[2].errors).toEqual(["Same mobile as row 3"]);
  });

  it("warns about missing pay rates and licences without blocking", () => {
    const rows = checkStaffRows([{ "First name": "A", "Last name": "B", Mobile: "0400 000 111" }], mapHeaders(["First name", "Last name", "Mobile"]).map, DEFAULT_ALLOWANCES);
    expect(rows[0].errors).toEqual([]);
    expect(rows[0].warnings).toEqual(["No pay rate: they can't be paid until one is set", "No licence number"]);
  });
});

describe("training library", () => {
  it("has well-formed courses with unique keys", () => {
    expect(new Set(TRAINING_LIBRARY.map((c) => c.key)).size).toBe(TRAINING_LIBRARY.length);
    expect(TRAINING_LIBRARY.filter((c) => c.mandatory).length).toBeGreaterThanOrEqual(8);
    for (const c of TRAINING_LIBRARY) {
      expect(c.questions.length).toBeGreaterThanOrEqual(6);
      for (const q of c.questions) expect(q.answer).toBeLessThan(q.options.length);
    }
  });
});
