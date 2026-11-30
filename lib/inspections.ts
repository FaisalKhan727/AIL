// Site inspections: the pure half (template items, validation, scoring).
// No database, no network, so the staff app, the console, the API and the
// unit tests share one set of rules.
import { z } from "zod";

export const ITEM_KINDS = ["PASS_FAIL", "SCORE_1_5", "TEXT"] as const;
export type ItemKind = (typeof ITEM_KINDS)[number];
export const ITEM_KIND_LABEL: Record<ItemKind, string> = { PASS_FAIL: "Pass / fail", SCORE_1_5: "Score 1 to 5", TEXT: "Note" };

export interface TemplateItem {
  id: string;
  text: string;
  kind: ItemKind;
  required: boolean;
  /** A failed critical item fails the whole inspection, whatever the score. */
  critical: boolean;
}

export const RESULTS = ["PASS", "ATTENTION", "FAIL"] as const;
export type InspectionResult = (typeof RESULTS)[number];

/** Score at or above which an inspection with no failed items passes. */
export const PASS_SCORE = 85;
/** Below this the inspection fails; between the two it needs attention. */
export const FAIL_SCORE = 60;
/** A 1-5 item scored at or below this counts as failed (for critical items and follow-ups). */
export const SCORE_FAIL_AT = 2;

export const MAX_ITEMS = 60;
export const MAX_PHOTOS = 6;
/** Bytes per photo after decoding. */
export const MAX_PHOTO_BYTES = 2_000_000;
export const PHOTO_MIME = ["image/jpeg", "image/png", "image/webp"] as const;

export const itemSchema = z.object({
  id: z.string().trim().min(1).max(40).regex(/^[A-Za-z0-9_-]+$/),
  text: z.string().trim().min(2, "Each item needs some text").max(300),
  kind: z.enum(ITEM_KINDS),
  required: z.boolean().default(true),
  critical: z.boolean().default(false),
});

export const itemsSchema = z
  .array(itemSchema)
  .min(1, "Add at least one checklist item")
  .max(MAX_ITEMS)
  .superRefine((items, ctx) => {
    const seen = new Set<string>();
    for (const it of items) {
      if (seen.has(it.id)) ctx.addIssue({ code: z.ZodIssueCode.custom, message: `Duplicate item id ${it.id}` });
      seen.add(it.id);
      if (it.critical && it.kind === "TEXT") ctx.addIssue({ code: z.ZodIssueCode.custom, message: "A note item can't be critical" });
    }
  });

/** Items stored on a template or inspection, dropping anything malformed. */
export function parseItems(raw: unknown): TemplateItem[] {
  if (!Array.isArray(raw)) return [];
  const out: TemplateItem[] = [];
  for (const x of raw) {
    const r = itemSchema.safeParse(x);
    if (r.success) out.push(r.data);
  }
  return out;
}

/** One answer: PASS | FAIL | NA for pass/fail, 1..5 for scores, text for notes. */
export interface Answer {
  value: string | number | null;
  note?: string;
}
export type Answers = Record<string, Answer>;

export const answerSchema = z.object({
  value: z.union([z.string().max(2000), z.number(), z.null()]),
  note: z.string().trim().max(1000).optional(),
});
export const answersSchema = z.record(z.string().max(40), answerSchema);

/** Did this answer fail its item? Text items never fail. */
export function itemFailed(item: TemplateItem, a: Answer | undefined): boolean {
  if (!a || a.value === null || a.value === "") return false;
  if (item.kind === "PASS_FAIL") return a.value === "FAIL";
  if (item.kind === "SCORE_1_5") return Number(a.value) <= SCORE_FAIL_AT;
  return false;
}

function answered(item: TemplateItem, a: Answer | undefined): boolean {
  if (!a || a.value === null) return false;
  if (item.kind === "PASS_FAIL") return a.value === "PASS" || a.value === "FAIL" || a.value === "NA";
  if (item.kind === "SCORE_1_5") { const n = Number(a.value); return Number.isInteger(n) && n >= 1 && n <= 5; }
  return typeof a.value === "string" && a.value.trim().length > 0;
}

/** Problems with a set of answers (unanswered required items, bad values), or [] when it can be submitted. */
export function validateAnswers(items: TemplateItem[], answers: Answers): string[] {
  const errors: string[] = [];
  for (const it of items) {
    const a = answers[it.id];
    if (a && a.value !== null && a.value !== "" && !answered(it, a)) errors.push(`"${it.text}" has an answer that isn't valid.`);
    else if (it.required && !answered(it, a)) errors.push(`Answer "${it.text}".`);
  }
  return errors;
}

export interface ScoreResult {
  /** 0-100 over the scored items that were answered (N/A and notes left out). */
  score: number;
  result: InspectionResult;
  criticalFailed: boolean;
  failedItems: string[];
  scoredItems: number;
}

/**
 * Pass/fail items score 1 or 0, 1-5 items score (n-1)/4; the score is the
 * average as a percentage. A failed critical item fails the inspection
 * outright. Otherwise: PASS at PASS_SCORE or more with nothing failed,
 * FAIL below FAIL_SCORE, ATTENTION in between (or any failed item).
 */
export function scoreInspection(items: TemplateItem[], answers: Answers): ScoreResult {
  let total = 0, n = 0, criticalFailed = false;
  const failedItems: string[] = [];
  for (const it of items) {
    const a = answers[it.id];
    if (!answered(it, a)) continue;
    if (itemFailed(it, a)) {
      failedItems.push(it.id);
      if (it.critical) criticalFailed = true;
    }
    if (it.kind === "PASS_FAIL") {
      if (a!.value === "NA") continue;
      total += a!.value === "PASS" ? 1 : 0;
      n++;
    } else if (it.kind === "SCORE_1_5") {
      total += (Number(a!.value) - 1) / 4;
      n++;
    }
  }
  const score = n === 0 ? 100 : Math.round((total / n) * 100);
  let result: InspectionResult;
  if (criticalFailed || score < FAIL_SCORE) result = "FAIL";
  else if (score >= PASS_SCORE && failedItems.length === 0) result = "PASS";
  else result = "ATTENTION";
  return { score, result, criticalFailed, failedItems, scoredItems: n };
}

/** Text shown for an answer in lists and the print view. */
export function answerLabel(item: TemplateItem, a: Answer | undefined): string {
  if (!a || a.value === null || a.value === "") return "Not answered";
  if (item.kind === "PASS_FAIL") return a.value === "PASS" ? "Pass" : a.value === "FAIL" ? "Fail" : "N/A";
  if (item.kind === "SCORE_1_5") return `${a.value} / 5`;
  return String(a.value);
}

/** Should managers be texted about this inspection? */
export const needsAlert = (s: Pick<ScoreResult, "result" | "criticalFailed">) => s.result === "FAIL" || s.criticalFailed;

// ---------------------------------------------------------------------------
// Starter templates: generic good-practice checks, edited to suit each site.
// ---------------------------------------------------------------------------

const it = (id: string, text: string, kind: ItemKind = "PASS_FAIL", critical = false, required = true): TemplateItem => ({ id, text, kind, required, critical });

export const STARTER_TEMPLATES: { key: string; name: string; items: TemplateItem[] }[] = [
  {
    key: "static-guard-v1",
    name: "Static guard site inspection",
    items: [
      it("on-post", "Guard is on post and alert", "PASS_FAIL", true),
      it("uniform", "Guard is in full, clean uniform"),
      it("licence", "Security licence is carried or displayed as the site requires", "PASS_FAIL", true),
      it("register", "Site register / occurrence book is up to date"),
      it("post-orders", "Guard can explain the post orders and their duties"),
      it("assignment", "Assignment instructions are on site and current"),
      it("radio", "Radio or phone is charged and working"),
      it("torch", "Torch and other issued equipment is working"),
      it("fit", "Guard appears fit for duty (rested, not impaired)", "PASS_FAIL", true),
      it("hazards", "Site hazards are known and recorded"),
      it("presentation", "Overall presentation and customer service", "SCORE_1_5"),
      it("comments", "Comments for the guard or the client", "TEXT", false, false),
    ],
  },
  {
    key: "mobile-patrol-v1",
    name: "Mobile patrol quality check",
    items: [
      it("checkpoints", "Checkpoints were scanned in the expected order"),
      it("locks", "Doors, gates and locks were checked and secured", "PASS_FAIL", true),
      it("vehicle", "Patrol vehicle is clean, marked and roadworthy"),
      it("reports", "Patrol reports are complete and on time"),
      it("keys", "Client keys and access cards are accounted for", "PASS_FAIL", true),
      it("quality", "Overall patrol quality", "SCORE_1_5"),
      it("comments", "Comments", "TEXT", false, false),
    ],
  },
];
