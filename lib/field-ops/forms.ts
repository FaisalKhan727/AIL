// Custom forms: the pure half. A form is a list of fields; a submission is a
// map of field id to answer. The builder, the staff app, the API and the tests
// share these definitions.
import { z } from "zod";

export const FIELD_TYPES = ["text", "textarea", "number", "yesno", "choice", "date", "time", "datetime", "photo", "signature", "location", "heading"] as const;
export type FieldType = (typeof FIELD_TYPES)[number];

export const FIELD_LABEL: Record<FieldType, string> = {
  text: "Short text",
  textarea: "Long text",
  number: "Number",
  yesno: "Yes / no",
  choice: "Choice",
  date: "Date",
  time: "Time",
  datetime: "Date and time",
  photo: "Photo",
  signature: "Signature",
  location: "Location",
  heading: "Section heading",
};

export const MAX_FIELDS = 60;
export const MAX_FILE_BYTES = 2_000_000;
export const MAX_FILES = 12;
export const FILE_MIME = ["image/jpeg", "image/png", "image/webp"] as const;

export const fieldSchema = z.object({
  id: z.string().regex(/^[a-z0-9_-]{1,40}$/i, "Field ids are letters, digits, - and _"),
  type: z.enum(FIELD_TYPES),
  label: z.string().trim().min(1, "Every field needs a label").max(200),
  help: z.string().trim().max(400).nullish(),
  required: z.boolean().default(false),
  options: z.array(z.string().trim().min(1).max(100)).max(30).optional(),
  multiple: z.boolean().optional(),
  min: z.number().finite().nullish(),
  max: z.number().finite().nullish(),
});
export type FormField = z.infer<typeof fieldSchema>;

export const fieldsSchema = z
  .array(fieldSchema)
  .min(1, "Add at least one field")
  .max(MAX_FIELDS, `Up to ${MAX_FIELDS} fields`)
  .superRefine((fields, ctx) => {
    const ids = new Set<string>();
    fields.forEach((f, i) => {
      if (ids.has(f.id)) ctx.addIssue({ code: "custom", path: [i, "id"], message: `Two fields share the id "${f.id}"` });
      ids.add(f.id);
      if (f.type === "choice" && (!f.options || f.options.length < 2)) ctx.addIssue({ code: "custom", path: [i, "options"], message: `"${f.label}" needs at least two choices` });
      if (f.type === "number" && f.min != null && f.max != null && f.min > f.max) ctx.addIssue({ code: "custom", path: [i, "min"], message: `"${f.label}": the minimum is above the maximum` });
    });
    if (!fields.some((f) => f.type !== "heading")) ctx.addIssue({ code: "custom", path: [], message: "Add at least one question" });
  });

export function parseFields(json: unknown): FormField[] {
  const r = z.array(fieldSchema).safeParse(json);
  return r.success ? r.data : [];
}

/** Photo and signature answers carry an image as a data URL; the server stores the bytes separately. */
export const isFileField = (f: Pick<FormField, "type">) => f.type === "photo" || f.type === "signature";

export type Answer = string | number | boolean | string[] | { lat: number; lng: number; accuracy?: number | null } | null;
export type Answers = Record<string, Answer>;

const DATA_URL = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/;

/** Bytes of a base64 data URL image, or null when it isn't a JPEG/PNG/WebP within the limit. */
export function dataUrlInfo(v: unknown): { mime: string; bytes: number } | null {
  if (typeof v !== "string") return null;
  const m = DATA_URL.exec(v);
  if (!m) return null;
  const b64 = m[2];
  const bytes = Math.floor((b64.length * 3) / 4) - (b64.endsWith("==") ? 2 : b64.endsWith("=") ? 1 : 0);
  if (bytes <= 0 || bytes > MAX_FILE_BYTES) return null;
  return { mime: m[1], bytes };
}

const isDate = (v: string) => /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`));
const isTime = (v: string) => /^([01]\d|2[0-3]):[0-5]\d$/.test(v);
const isDateTime = (v: string) => /^\d{4}-\d{2}-\d{2}T([01]\d|2[0-3]):[0-5]\d$/.test(v) && !Number.isNaN(Date.parse(`${v}:00Z`));

function empty(v: unknown): boolean {
  return v === undefined || v === null || v === "" || (Array.isArray(v) && v.length === 0);
}

/**
 * Check answers against the fields. Returns the problems (first one is shown)
 * and the answers cleaned to the declared fields. Signatures must be PNG.
 */
export function validateAnswers(fields: FormField[], answers: Record<string, unknown>): { problems: string[]; clean: Answers } {
  const problems: string[] = [];
  const clean: Answers = {};
  let files = 0;
  for (const f of fields) {
    if (f.type === "heading") continue;
    const v = answers[f.id];
    if (empty(v)) {
      if (f.required) problems.push(`"${f.label}" is required`);
      continue;
    }
    switch (f.type) {
      case "text":
      case "textarea": {
        if (typeof v !== "string") { problems.push(`"${f.label}" must be text`); break; }
        const max = f.type === "text" ? 500 : 5000;
        if (v.length > max) { problems.push(`"${f.label}" is too long (${max} characters max)`); break; }
        clean[f.id] = v.trim();
        break;
      }
      case "number": {
        const n = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN;
        if (!Number.isFinite(n)) { problems.push(`"${f.label}" must be a number`); break; }
        if (f.min != null && n < f.min) { problems.push(`"${f.label}" must be at least ${f.min}`); break; }
        if (f.max != null && n > f.max) { problems.push(`"${f.label}" must be at most ${f.max}`); break; }
        clean[f.id] = n;
        break;
      }
      case "yesno":
        if (typeof v !== "boolean") { problems.push(`Answer yes or no to "${f.label}"`); break; }
        clean[f.id] = v;
        break;
      case "choice": {
        const opts = f.options ?? [];
        const picked = Array.isArray(v) ? v : [v];
        if (!picked.every((p) => typeof p === "string" && opts.includes(p))) { problems.push(`Pick from the choices for "${f.label}"`); break; }
        if (!f.multiple && picked.length > 1) { problems.push(`Pick one choice for "${f.label}"`); break; }
        clean[f.id] = f.multiple ? (picked as string[]) : (picked[0] as string);
        break;
      }
      case "date":
      case "time":
      case "datetime": {
        const ok = typeof v === "string" && (f.type === "date" ? isDate(v) : f.type === "time" ? isTime(v) : isDateTime(v));
        if (!ok) { problems.push(`"${f.label}" isn't a valid ${f.type === "datetime" ? "date and time" : f.type}`); break; }
        clean[f.id] = v as string;
        break;
      }
      case "photo":
      case "signature": {
        const info = dataUrlInfo(v);
        if (!info) { problems.push(`The ${f.type} for "${f.label}" couldn't be read (JPEG, PNG or WebP under 2 MB)`); break; }
        if (f.type === "signature" && info.mime !== "image/png") { problems.push(`The signature for "${f.label}" must be a PNG drawing`); break; }
        if (++files > MAX_FILES) { problems.push(`Up to ${MAX_FILES} photos and signatures per form`); break; }
        clean[f.id] = v as string;
        break;
      }
      case "location": {
        const o = v as { lat?: unknown; lng?: unknown; accuracy?: unknown };
        const lat = Number(o?.lat), lng = Number(o?.lng);
        if (typeof v !== "object" || !Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) { problems.push(`The location for "${f.label}" isn't valid`); break; }
        const acc = Number(o.accuracy);
        clean[f.id] = { lat, lng, accuracy: Number.isFinite(acc) && acc >= 0 ? acc : null };
        break;
      }
    }
  }
  return { problems, clean };
}

/** Human-readable answer for lists, exports and search (files as "Photo attached"). */
export function answerText(f: Pick<FormField, "type">, v: Answer | undefined): string {
  if (v === undefined || v === null || v === "") return "";
  switch (f.type) {
    case "yesno": return v ? "Yes" : "No";
    case "photo": return "Photo attached";
    case "signature": return "Signed";
    case "location": {
      const o = v as { lat: number; lng: number };
      return `${o.lat.toFixed(5)}, ${o.lng.toFixed(5)}`;
    }
    default: return Array.isArray(v) ? v.join(", ") : String(v);
  }
}

/** Lower-case text of every answer, for the console search. */
export function searchTextOf(fields: FormField[], answers: Answers, extra: string[] = []): string {
  const parts = [...extra];
  for (const f of fields) {
    if (isFileField(f) || f.type === "heading") continue;
    const t = answerText(f, answers[f.id]);
    if (t) parts.push(t);
  }
  return parts.join(" • ").toLowerCase().slice(0, 8000);
}

/** CSV cell, quoted, with formula-looking values neutralised for spreadsheets. */
export function csvCell(v: string): string {
  const safe = /^[=+\-@\t\r]/.test(v) ? `'${v}` : v;
  return `"${safe.replace(/"/g, '""')}"`;
}

/** A starter form so a new company sees what forms can do. */
export const STARTER_FORMS: { name: string; description: string; fields: FormField[] }[] = [
  {
    name: "Vehicle pre-start check",
    description: "Before driving a patrol vehicle.",
    fields: [
      { id: "rego", type: "text", label: "Vehicle registration", required: true },
      { id: "odometer", type: "number", label: "Odometer (km)", required: true, min: 0 },
      { id: "tyres", type: "yesno", label: "Tyres and lights OK", required: true },
      { id: "fuel", type: "choice", label: "Fuel level", required: true, options: ["Full", "3/4", "1/2", "1/4", "Low"] },
      { id: "damage", type: "photo", label: "Photo of any damage", required: false },
      { id: "sig", type: "signature", label: "Driver signature", required: true },
    ],
  },
  {
    name: "Fire equipment check",
    description: "Monthly check of extinguishers, hose reels and exits.",
    fields: [
      { id: "ext", type: "yesno", label: "Extinguishers present, tagged and in date", required: true },
      { id: "exits", type: "yesno", label: "Exits clear and signs lit", required: true },
      { id: "notes", type: "textarea", label: "Notes", required: false },
      { id: "where", type: "location", label: "Where checked", required: false },
    ],
  },
];
