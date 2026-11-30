import { describe, expect, it } from "vitest";
import { fmtSpan, nearestIndex, parseTime, spanMins, timeOptions, to12h } from "@/lib/time-input";

describe("parseTime", () => {
  const cases: [string, string | null][] = [
    ["10p", "22:00"], ["10pm", "22:00"], ["10 PM", "22:00"], ["10:30 pm", "22:30"], ["1030p", "22:30"], ["7.30am", "07:30"],
    ["12am", "00:00"], ["12pm", "12:00"], ["12:15a", "00:15"], ["2230", "22:30"], ["0600", "06:00"], ["600", "06:00"], ["22", "22:00"],
    ["9", "09:00"], ["0", "00:00"], ["14:05", "14:05"], ["noon", "12:00"], ["midnight", "00:00"], ["22h30", "22:30"],
    ["24", null], ["13pm", null], ["0am", null], ["10:60", null], ["10:5", null], ["abc", null], ["", null], ["2500", null],
  ];
  for (const [inp, out] of cases) it(`"${inp}" -> ${out}`, () => expect(parseTime(inp)).toBe(out));
});

describe("time helpers", () => {
  it("formats 12-hour", () => { expect(to12h("22:00")).toBe("10:00 pm"); expect(to12h("00:30")).toBe("12:30 am"); expect(to12h("12:00")).toBe("12:00 pm"); });
  it("spans past midnight", () => { expect(spanMins("22:00", "02:00")).toBe(240); expect(spanMins("08:00", "16:30")).toBe(510); expect(spanMins("08:00", "08:00")).toBe(1440); });
  it("formats spans", () => { expect(fmtSpan(240)).toBe("4 h"); expect(fmtSpan(30)).toBe("30 min"); expect(fmtSpan(270)).toBe("4 h 30 min"); });
  it("lists options", () => {
    expect(timeOptions(30)).toHaveLength(48);
    const after = timeOptions(30, "22:00");
    expect(after[0]).toBe("22:30"); expect(after[7]).toBe("02:00"); expect(after.at(-1)).toBe("22:00");
  });
  it("finds the nearest option across midnight", () => {
    const o = timeOptions(15);
    expect(o[nearestIndex(o, "23:59")]).toBe("00:00");
    expect(o[nearestIndex(o, "10:07")]).toBe("10:00");
  });
});
