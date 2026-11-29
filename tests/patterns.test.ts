import { describe, expect, it } from "vitest";
import { formatInTimeZone } from "date-fns-tz";
import { expandPatterns, fmtDays, missingFromRoster, patternHours, PRESETS } from "@/lib/scheduling/patterns";

const TZ = "Australia/Melbourne";
const local = (d: Date) => formatInTimeZone(d, TZ, "EEE dd/MM HH:mm");
const crown = PRESETS.find((p) => p.key === "3x8-8")!.shifts.map((s, i) => ({ id: `t${i}`, siteId: "crown", role: null, headcount: i === 2 ? 2 : 1, active: true, daysOfWeek: "MON,TUE,WED,THU,FRI,SAT,SUN", ...s }));

describe("shift patterns", () => {
  it("turns Crown Casino's three shifts into dated shifts", () => {
    const occ = expandPatterns(crown, "2026-12-07", "2026-12-07", TZ); // Monday
    expect(occ.map((o) => `${o.name} ${local(o.start)} → ${local(o.end)} ×${o.headcount}`)).toEqual([
      "Night Mon 07/12 00:00 → Mon 07/12 08:00 ×2",
      "Day Mon 07/12 08:00 → Mon 07/12 16:00 ×1",
      "Evening Mon 07/12 16:00 → Tue 08/12 00:00 ×1",
    ]);
  });
  it("keeps wall-clock times across the daylight-saving change", () => {
    // DST ends 5 April 2026 in Victoria: the night is 9 real hours long.
    const night = expandPatterns([{ ...crown[1], startTime: "22:00", endTime: "06:00" }], "2026-04-04", "2026-04-04", TZ)[0];
    expect(local(night.start)).toBe("Sat 04/04 22:00");
    expect(local(night.end)).toBe("Sun 05/04 06:00");
    expect((night.end.getTime() - night.start.getTime()) / 3_600_000).toBe(9);
  });
  it("respects days of the week and inactive patterns", () => {
    const weekdays = [{ ...crown[0], daysOfWeek: "MON,TUE,WED,THU,FRI" }, { ...crown[1], active: false }];
    const occ = expandPatterns(weekdays, "2026-12-05", "2026-12-08", TZ); // Sat–Tue
    expect(occ.map((o) => local(o.start))).toEqual(["Mon 07/12 08:00", "Tue 08/12 08:00"]);
  });
  it("only adds what the roster doesn't already have", () => {
    const occ = expandPatterns(crown, "2026-12-07", "2026-12-07", TZ);
    const night = occ[0];
    const need = missingFromRoster(occ, [{ siteId: "crown", start: night.start, end: night.end }]);
    expect(need.map((n) => `${n.name}×${n.count}`)).toEqual(["Night×1", "Day×1", "Evening×1"]);
    expect(missingFromRoster(occ, occ.flatMap((o) => Array(o.headcount).fill({ siteId: o.siteId, start: o.start, end: o.end })))).toEqual([]);
  });
  it("describes hours and days", () => {
    expect(patternHours("16:00", "00:00")).toBe(8);
    expect(patternHours("18:00", "06:00")).toBe(12);
    expect(fmtDays("MON,TUE,WED,THU,FRI")).toBe("Weekdays");
    expect(fmtDays("SAT,SUN")).toBe("Weekends");
    expect(fmtDays("MON,WED")).toBe("Mon, Wed");
  });
});
