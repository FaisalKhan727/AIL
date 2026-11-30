// Custom forms: database side. Submissions keep a copy of the fields as they
// were, so editing a form later never changes past answers. Photos and
// signatures are stored as FormFile rows and replaced in the answers by
// { fileId } references.
import { z } from "zod";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { enqueueMany, type NewJob } from "@/lib/jobs";
import { decodeImage, managerIds, opIdSchemaRe, settingsOf } from "@/lib/server/field-ops/common";
import { fieldsSchema, isFileField, parseFields, searchTextOf, validateAnswers, type Answers, type FormField } from "@/lib/field-ops/forms";

export const templateSchema = z.object({
  name: z.string().trim().min(2, "Name the form").max(120),
  description: z.string().trim().max(500).nullish().transform((v) => v || null),
  fields: fieldsSchema,
  siteIds: z.array(z.string().min(1).max(64)).max(500).default([]),
  active: z.boolean().default(true),
  notifyOnSubmit: z.boolean().default(false),
  attachToReport: z.boolean().default(false),
});

export const submissionSchema = z.object({
  clientOpId: z.string().regex(opIdSchemaRe).nullish(),
  templateId: z.string().min(1).max(64),
  siteId: z.string().max(64).nullish(),
  submittedAt: z.string().datetime({ offset: true }).nullish(),
  answers: z.record(z.unknown()),
  lat: z.number().finite().nullish(),
  lng: z.number().finite().nullish(),
});
export type FormSubmissionInput = z.infer<typeof submissionSchema>;

/** Forms a guard can fill in at these locations. */
export async function formsFor(companyId: string, siteIds: string[]) {
  const rows = await prisma.formTemplate.findMany({ where: { companyId, active: true }, orderBy: { name: "asc" } });
  return rows
    .filter((t) => !t.siteIds.length || t.siteIds.some((s) => siteIds.includes(s)))
    .map((t) => ({ id: t.id, name: t.name, description: t.description, version: t.version, siteIds: t.siteIds, fields: parseFields(t.fields) }));
}

export interface Submitter { kind: "guard" | "admin"; id: string; name: string; offline?: boolean }

export async function submitForm(companyId: string, by: Submitter, d: FormSubmissionInput, allowedSiteIds: string[] | null, now: Date = new Date()) {
  if (d.clientOpId) {
    const seen = await prisma.formSubmission.findUnique({ where: { companyId_clientOpId: { companyId, clientOpId: d.clientOpId } }, select: { id: true } });
    if (seen) return { ok: true as const, id: seen.id, duplicate: true };
  }
  const t = await prisma.formTemplate.findFirst({ where: { id: d.templateId, companyId } });
  if (!t || !t.active) return { ok: false as const, status: 404, message: "That form isn't available any more." };
  if (d.siteId) {
    const site = await prisma.site.findFirst({ where: { id: d.siteId, companyId }, select: { id: true } });
    if (!site || (allowedSiteIds && !allowedSiteIds.includes(d.siteId))) return { ok: false as const, status: 404, message: "That location wasn't found." };
    if (t.siteIds.length && !t.siteIds.includes(d.siteId)) return { ok: false as const, status: 400, message: "This form isn't used at that location." };
  } else if (t.siteIds.length) {
    return { ok: false as const, status: 400, message: "Choose the location this form is for." };
  }
  const fields = parseFields(t.fields);
  const { problems, clean } = validateAnswers(fields, d.answers);
  if (problems.length) return { ok: false as const, status: 400, message: problems[0] };

  const files: { fieldId: string; kind: string; mime: string; data: Buffer }[] = [];
  for (const f of fields.filter(isFileField)) {
    const v = clean[f.id];
    if (typeof v !== "string") continue;
    const img = decodeImage(v, f.type === "signature" ? "image/png" : undefined);
    if (!img) return { ok: false as const, status: 400, message: `The ${f.type} for "${f.label}" couldn't be read.` };
    files.push({ fieldId: f.id, kind: f.type === "signature" ? "SIGNATURE" : "PHOTO", mime: img.mime, data: img.data });
    delete clean[f.id];
  }
  const submittedAt = d.submittedAt && new Date(d.submittedAt) < now ? new Date(d.submittedAt) : now;
  let shiftId: string | null = null;
  if (by.kind === "guard") {
    const s = await prisma.shift.findFirst({ where: { companyId, guardId: by.id, clockInAt: { not: null, lte: submittedAt }, OR: [{ clockOutAt: null }, { clockOutAt: { gte: submittedAt } }], ...(d.siteId ? { siteId: d.siteId } : {}) }, orderBy: { clockInAt: "desc" }, select: { id: true } });
    shiftId = s?.id ?? null;
  }
  try {
    const row = await prisma.$transaction(async (tx) => {
      const sub = await tx.formSubmission.create({
        data: {
          companyId, templateId: t.id, templateName: t.name, version: t.version, fields: fields as unknown as Prisma.InputJsonValue,
          answers: clean as unknown as Prisma.InputJsonValue, siteId: d.siteId ?? null, shiftId,
          guardId: by.kind === "guard" ? by.id : null, adminUserId: by.kind === "admin" ? by.id : null, submittedBy: by.name, submittedAt,
          lat: d.lat ?? null, lng: d.lng ?? null, recordedOffline: Boolean(by.offline), clientOpId: d.clientOpId ?? null,
          searchText: searchTextOf(fields, clean, [t.name, by.name]),
        },
        select: { id: true },
      });
      if (files.length) {
        await tx.formFile.createMany({ data: files.map((f) => ({ submissionId: sub.id, fieldId: f.fieldId, kind: f.kind, mime: f.mime, size: f.data.length, data: f.data })) });
      }
      return sub;
    });
    if (t.notifyOnSubmit) await notifySubmitted(companyId, t.name, by.name, d.siteId ?? null, row.id);
    return { ok: true as const, id: row.id, duplicate: false };
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002" && d.clientOpId) {
      const seen = await prisma.formSubmission.findUniqueOrThrow({ where: { companyId_clientOpId: { companyId, clientOpId: d.clientOpId } }, select: { id: true } });
      return { ok: true as const, id: seen.id, duplicate: true };
    }
    throw e;
  }
}

async function notifySubmitted(companyId: string, form: string, who: string, siteId: string | null, id: string) {
  const [admins, cfg, site] = await Promise.all([
    managerIds(companyId),
    settingsOf(companyId, ["form_alert_phones"]),
    siteId ? prisma.site.findFirst({ where: { id: siteId, companyId }, select: { name: true } }) : null,
  ]);
  const where = site ? ` at ${site.name}` : "";
  const jobs: NewJob[] = [];
  if (admins.length) jobs.push({ kind: "push.send", companyId, payload: { companyId, recipients: admins.map((a) => ({ type: "ADMIN", id: a })), message: { title: `Form submitted: ${form}`, body: `${who}${where}`, data: { type: "form", submissionId: id } } } });
  const phones = (cfg.form_alert_phones ?? "").split(",").map((p) => p.trim()).filter(Boolean).slice(0, 5);
  for (const p of phones) jobs.push({ kind: "sms.send", companyId, payload: { to: p, body: `Vigilo: ${who} submitted "${form}"${where}.` }, dedupeKey: `form:${id}:${p}` });
  await enqueueMany(jobs);
}

/** Answers with file references, for the console. */
export function displayAnswers(fields: FormField[], answers: Answers, files: { id: string; fieldId: string; kind: string }[]) {
  return fields.filter((f) => f.type !== "heading").map((f) => {
    const file = files.find((x) => x.fieldId === f.id);
    return { id: f.id, label: f.label, type: f.type, value: isFileField(f) ? null : answers[f.id] ?? null, fileId: file?.id ?? null };
  });
}
