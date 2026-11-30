import { describe, expect, it } from "vitest";
import { groupByVersion, versionOn } from "@/lib/payroll-versions";

const v = (id: string, effectiveFrom: string, status = "APPROVED") => ({ id, effectiveFrom, status, rules: { id } });
const versions = [v("old", "2000-01-01"), v("fy27", "2026-07-01"), v("draft", "2026-08-01", "DRAFT"), v("gone", "2026-09-01", "RETIRED")];

describe("pay rule versions", () => {
  it("uses the latest approved version on or before the date", () => {
    expect(versionOn(versions, "2026-06-30")?.id).toBe("old");
    expect(versionOn(versions, "2026-07-01")?.id).toBe("fy27");
    expect(versionOn(versions, "2026-08-15")?.id).toBe("fy27"); // drafts don't apply
    expect(versionOn(versions, "2026-10-01")?.id).toBe("fy27"); // nor retired ones
    expect(versionOn([v("x", "2027-01-01")], "2026-01-01")).toBeNull();
  });
  it("splits a pay period that spans a change", () => {
    const shifts = [{ d: "2026-06-29" }, { d: "2026-06-30" }, { d: "2026-07-01" }, { d: "2026-07-02" }];
    const g = groupByVersion(versions, shifts, (s) => s.d);
    expect(g.map((x) => [x.version?.id, x.items.map((i) => i.d)])).toEqual([["old", ["2026-06-29", "2026-06-30"]], ["fy27", ["2026-07-01", "2026-07-02"]]]);
  });
});
