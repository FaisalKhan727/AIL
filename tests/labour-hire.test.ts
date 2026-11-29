import { describe, expect, it } from "vitest";
import { checkLabourHire, checkVic, lookupAbn, mapVicStatus, parseJsonp, parseVicCsv, pickVicRow, qldRecordFields, validAbn } from "@/lib/labour-hire";

// Shape of the Victorian register's CSV export (as returned on 30 Nov 2026).
const VIC_CSV = `"Labour Hire Authority - Public Register"
"2 records found"
Licence number,Licence status,Licence holder / Applicant name,Date granted,Expiry date,Business name,Business address,ABN,ACN,Conditions,Industry
"VICLHL01163","Active","ADECCO INDUSTRIAL PTY LTD","21/10/2019","21/10/2028","","L 15 28 Freshwater Pl, SOUTHBANK, VIC, 3006, Australia","39 004 366 634","004 366 634","No","Administrative and support services"
"VICLHL01041","Expired","ADECCO PROJECTS AUST PTY LIMITED","04/10/2019","04/10/2022","","28 Freshwater Pl L 16","70 076 981 756","076 981 756","No",""`;

describe("Victorian register", () => {
  it("parses the CSV export", () => {
    const rows = parseVicCsv(VIC_CSV);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ licenceNumber: "VICLHL01163", status: "Active", abn: "39004366634", expires: "2028-10-21" });
  });
  it("matches by licence number, or the active licence for an ABN", () => {
    const rows = parseVicCsv(VIC_CSV);
    expect(pickVicRow(rows, { licenceNumber: "viclhl01041" })?.status).toBe("Expired");
    expect(pickVicRow(rows, { abn: "39 004 366 634" })?.licenceNumber).toBe("VICLHL01163");
    expect(pickVicRow(rows, { abn: "11111111111" })).toBeNull();
  });
  it("maps the register's statuses", () => {
    expect(["Active", "Expired", "Suspended", "Cancelled", "Cancelled at licensee's request", "Refused", "Renewal refused"].map(mapVicStatus))
      .toEqual(["ACTIVE", "EXPIRED", "SUSPENDED", "CANCELLED", "CANCELLED", "REFUSED", "REFUSED"]);
  });
  it("checks through the export endpoint", async () => {
    let body: Record<string, string> = {};
    const f = (async (_u: string, init: RequestInit) => { body = JSON.parse(init.body as string); return new Response(VIC_CSV); }) as unknown as typeof fetch;
    const r = await checkVic({ licenceNumber: "VICLHL01163" }, f);
    expect(body).toMatchObject({ SearchBy: "LicenceNumber", LicenceNumber: "VICLHL01163" });
    expect(r).toMatchObject({ status: "ACTIVE", holder: "ADECCO INDUSTRIAL PTY LTD", expiresAt: "2028-10-21" });
    const miss = await checkVic({ licenceNumber: "VICLHL99999" }, f);
    expect(miss.status).toBe("NOT_FOUND");
  });
});

describe("Queensland register", () => {
  it("reads grid records", () => {
    const rec = { Attributes: [
      { Name: "sab_licenceid", DisplayValue: "LHL-02181-X7P0X" },
      { Name: "sab_publiclistofapplicants", DisplayValue: "ADECCO AUSTRALIA PTY LTD" },
      { Name: "a_c7c4ebe6e415e811a84d000d3ad11a22.sab_expirydate", DisplayValue: "24/07/2027" },
      { Name: "sab_hasconditions", DisplayValue: "No" },
    ] };
    expect(qldRecordFields(rec)).toMatchObject({ licenceNumber: "LHL-02181-X7P0X", holder: "ADECCO AUSTRALIA PTY LTD", expires: "2027-07-24", conditions: "No" });
  });
});

describe("manual states", () => {
  it("asks for a recorded check in SA and ACT", async () => {
    const r = await checkLabourHire("SA", { licenceNumber: "X" });
    expect(r.status).toBe("MANUAL_REQUIRED");
    expect(r.url).toContain("cbs.sa.gov.au");
  });
});

describe("ABN", () => {
  it("validates the checksum", () => {
    expect(validAbn("39 004 366 634")).toBe(true);
    expect(validAbn("51 824 753 556")).toBe(true);
    expect(validAbn("39 004 366 635")).toBe(false);
    expect(validAbn("123")).toBe(false);
  });
  it("parses JSONP and reports ABN Lookup errors", async () => {
    expect(parseJsonp<{ a: number }>('callback({"a":1})')).toEqual({ a: 1 });
    const f = (async () => new Response('callback({"Abn":"","AbnStatus":"","EntityName":"","Gst":null,"Message":"The GUID entered is not recognised as a Registered Party"})')) as unknown as typeof fetch;
    const r = await lookupAbn("39004366634", "bad-guid", f);
    expect(r.ok).toBe(false);
    expect(r.message).toContain("not recognised");
    const ok = (async () => new Response('cb({"Abn":"39004366634","AbnStatus":"Active","EntityName":"ADECCO INDUSTRIAL PTY LTD","Gst":"2000-07-01","Message":""})')) as unknown as typeof fetch;
    expect(await lookupAbn("39004366634", "guid", ok)).toMatchObject({ ok: true, active: true, gstRegistered: true });
  });
});
