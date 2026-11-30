import { describe, expect, it } from "vitest";
import {
  FAIL_SCORE, PASS_SCORE, STARTER_TEMPLATES, answerLabel, itemsSchema, needsAlert, parseItems, scoreInspection, validateAnswers,
  type Answers, type TemplateItem,
} from "@/lib/inspections";

const item = (id: string, kind: TemplateItem["kind"] = "PASS_FAIL", critical = false, required = true): TemplateItem => ({ id, text: `Item ${id}`, kind, required, critical });
const pass = (ids: string[]): Answers => Object.fromEntries(ids.map((i) => [i, { value: "PASS" }]));

describe("scoreInspection", () => {
  const items = [item("a"), item("b"), item("c"), item("d", "PASS_FAIL", true), item("s", "SCORE_1_5"), item("t", "TEXT", false, false)];

  it("scores all passes and a 5 as 100 and passes", () => {
    const r = scoreInspection(items, { ...pass(["a", "b", "c", "d"]), s: { value: 5 }, t: { value: "fine" } });
    expect(r).toMatchObject({ score: 100, result: "PASS", criticalFailed: false, failedItems: [], scoredItems: 5 });
  });

  it("scores 1-5 items as (n-1)/4 and leaves notes and N/A out", () => {
    // a,b pass; c N/A; d pass; s = 3 → (1+1+1+0.5)/4 = 87.5 → 88
    const r = scoreInspection(items, { a: { value: "PASS" }, b: { value: "PASS" }, c: { value: "NA" }, d: { value: "PASS" }, s: { value: 3 } });
    expect(r.score).toBe(88);
    expect(r.scoredItems).toBe(4);
    expect(r.result).toBe("PASS");
  });

  it("a non-critical fail means attention even with a high score", () => {
    const many = Array.from({ length: 10 }, (_, i) => item(`x${i}`));
    const r = scoreInspection(many, { ...pass(many.map((m) => m.id)), x3: { value: "FAIL" } });
    expect(r.score).toBe(90);
    expect(r.score).toBeGreaterThanOrEqual(PASS_SCORE);
    expect(r.result).toBe("ATTENTION");
    expect(r.failedItems).toEqual(["x3"]);
  });

  it("a failed critical item caps the result at FAIL whatever the score", () => {
    const many = [...Array.from({ length: 19 }, (_, i) => item(`x${i}`)), item("crit", "PASS_FAIL", true)];
    const r = scoreInspection(many, { ...pass(many.map((m) => m.id)), crit: { value: "FAIL" } });
    expect(r.score).toBe(95);
    expect(r.criticalFailed).toBe(true);
    expect(r.result).toBe("FAIL");
    expect(needsAlert(r)).toBe(true);
  });

  it("a critical 1-5 item scored 2 or less is a critical failure", () => {
    const r = scoreInspection([item("a"), item("q", "SCORE_1_5", true)], { a: { value: "PASS" }, q: { value: 2 } });
    expect(r.criticalFailed).toBe(true);
    expect(r.result).toBe("FAIL");
    expect(scoreInspection([item("q", "SCORE_1_5", true)], { q: { value: 3 } }).criticalFailed).toBe(false);
  });

  it("fails below the fail score, needs attention between", () => {
    const four = [item("a"), item("b"), item("c"), item("e")];
    const half = scoreInspection(four, { a: { value: "PASS" }, b: { value: "PASS" }, c: { value: "FAIL" }, e: { value: "FAIL" } });
    expect(half.score).toBe(50);
    expect(half.score).toBeLessThan(FAIL_SCORE);
    expect(half.result).toBe("FAIL");
    const three = scoreInspection(four, { a: { value: "PASS" }, b: { value: "PASS" }, c: { value: "PASS" }, e: { value: "FAIL" } });
    expect(three).toMatchObject({ score: 75, result: "ATTENTION" });
    expect(needsAlert(three)).toBe(false);
  });

  it("an inspection with nothing scored is 100", () => {
    expect(scoreInspection([item("t", "TEXT")], { t: { value: "All quiet" } })).toMatchObject({ score: 100, result: "PASS" });
  });
});

describe("validateAnswers", () => {
  const items = [item("a"), item("s", "SCORE_1_5"), item("t", "TEXT", false, false)];
  it("requires required items and accepts optional gaps", () => {
    expect(validateAnswers(items, { a: { value: "PASS" }, s: { value: 4 } })).toEqual([]);
    expect(validateAnswers(items, { a: { value: "PASS" } })).toHaveLength(1);
  });
  it("rejects values that don't fit the item", () => {
    expect(validateAnswers(items, { a: { value: "MAYBE" }, s: { value: 4 } })[0]).toMatch(/isn't valid/);
    expect(validateAnswers(items, { a: { value: "PASS" }, s: { value: 7 } })[0]).toMatch(/isn't valid/);
  });
});

describe("templates", () => {
  it("starter templates are valid and have critical items", () => {
    for (const t of STARTER_TEMPLATES) {
      expect(itemsSchema.safeParse(t.items).success).toBe(true);
      expect(t.items.some((i) => i.critical)).toBe(true);
    }
    const s = STARTER_TEMPLATES[0];
    expect(s.name).toBe("Static guard site inspection");
    expect(s.items.map((i) => i.id)).toEqual(expect.arrayContaining(["on-post", "uniform", "licence", "register", "post-orders", "radio", "fit", "assignment", "hazards"]));
  });
  it("rejects duplicate ids and critical notes", () => {
    expect(itemsSchema.safeParse([item("a"), item("a")]).success).toBe(false);
    expect(itemsSchema.safeParse([item("n", "TEXT", true)]).success).toBe(false);
  });
  it("parseItems drops malformed entries", () => {
    expect(parseItems([item("a"), { id: "b" }, null, "x"]).map((i) => i.id)).toEqual(["a"]);
    expect(parseItems("nope")).toEqual([]);
  });
  it("labels answers", () => {
    expect(answerLabel(item("a"), { value: "NA" })).toBe("N/A");
    expect(answerLabel(item("s", "SCORE_1_5"), { value: 4 })).toBe("4 / 5");
    expect(answerLabel(item("a"), undefined)).toBe("Not answered");
  });
});
