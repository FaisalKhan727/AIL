// Site inspections: database side. Shared by the staff app routes (a
// supervisor on a phone, possibly replaying an offline submission) and the
// console routes (an admin inspecting from the office).
import { z } from "zod";
import type { Prisma } from "@prisma/client";
import { formatInTimeZone } from "date-fns-tz";
import { prisma } from "@/lib/prisma";
import { jsonError, requireGuard } from "@/lib/api";
import { APP_TZ } from "@/lib/date";
import { trySms } from "@/lib/server/ops";
import { decodeDataUrl } from "@/lib/server/licences";
import { publicBase } from "@/lib/server/documents";
import { periodBounds } from "@/lib/server/payroll";
import {
  MAX_PHOTOS, MAX_PHOTO_BYTES, PHOTO_MIME, STARTER_TEMPLATES, answersSchema, needsAlert, parseItems, scoreInspection, validateAnswers,
  type Answers,
} from "@/lib/inspections";

export async function companyTz(companyId: string): Promise<string> {
  const row = await prisma.setting.findUnique({ where: { companyId_key: { companyId, key: "timezone" } } });
  return row?.value || APP_TZ;
}

/** The built-in starter templates, added once per company. */
export async function ensureStarterTemplates(companyId: string) {
  const have = await prisma.inspectionTemplate.findMany({ where: { companyId, builtinKey: { not: null } }, select: { builtinKey: true } });
  const missing = STARTER_TEMPLATES.filter((t) => !have.some((h) => h.builtinKey === t.key));
  if (!missing.length) return;
  await prisma.inspectionTemplate.createMany({
    data: missing.map((t) => ({ companyId, name: t.name, items: t.items as unknown as Prisma.InputJsonValue, builtinKey: t.key })),
    skipDuplicates: true,
  });
}

// ---------------------------------------------------------------------------
// Submission
// ---------------------------------------------------------------------------

const ymd = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Date must be yyyy-MM-dd");
const coord = z.number().finite().nullish();

export const photoSchema = z.object({
  // data:<mime>;base64,<payload>; photos are downscaled in the browser first.
  dataUrl: z.string().max(2_800_000, "A photo is too large (2 MB max)"),
  itemId: z.string().max(40).nullish(),
});

export const actionInputSchema = z.object({
  text: z.string().trim().min(2, "Describe the follow-up").max(500),
  assignee: z.string().trim().max(120).nullish(),
  dueDate: ymd.nullish().or(z.literal("").transform(() => null)),
  itemId: z.string().max(40).nullish(),
});

export const submissionSchema = z.object({
  /** Client-generated id; a replayed submission with the same id is applied once. */
  clientOpId: z.string().trim().min(8).max(64).regex(/^[A-Za-z0-9_-]+$/).optional(),
  siteId: z.string().min(1).max(64),
  templateId: z.string().min(1).max(64),
  guardId: z.string().max(64).nullish(),
  shiftId: z.string().max(64).nullish(),
  startedAt: z.string().datetime({ offset: true }).optional(),
  completedAt: z.string().datetime({ offset: true }).optional(),
  answers: answersSchema,
  notes: z.string().trim().max(4000).nullish(),
  lat: coord,
  lng: coord,
  photos: z.array(photoSchema).max(MAX_PHOTOS, `Up to ${MAX_PHOTOS} photos`).default([]),
  actions: z.array(actionInputSchema).max(30).default([]),
});
export type Submission = z.infer<typeof submissionSchema>;

export type Inspector = { kind: "guard"; guardId: string; name: string } | { kind: "admin"; userId: string; name: string };

export type SubmitResult =
  | { ok: true; id: string; duplicate: boolean; score: number; result: string; notified: number }
  | { ok: false; status: number; message: string };

/** Decode one photo: JPEG, PNG or WebP only, at most MAX_PHOTO_BYTES. */
export function decodePhoto(dataUrl: string): { mime: string; data: Buffer } | null {
  const d = decodeDataUrl(dataUrl);
  if (!d || !(PHOTO_MIME as readonly string[]).includes(d.mime) || d.data.length > MAX_PHOTO_BYTES) return null;
  return d;
}

const dateOnly = (s: string | null | undefined) => (s ? new Date(`${s}T00:00:00.000Z`) : null);

export async function submitInspection(companyId: string, inspector: Inspector, d: Submission, now: Date = new Date()): Promise<SubmitResult> {
  if (d.clientOpId) {
    const seen = await prisma.inspection.findUnique({ where: { companyId_clientOpId: { companyId, clientOpId: d.clientOpId } } });
    if (seen) return { ok: true, id: seen.id, duplicate: true, score: seen.score, result: seen.result, notified: 0 };
  }
  const [site, template, guard, shift] = await Promise.all([
    prisma.site.findFirst({ where: { id: d.siteId, companyId }, select: { id: true, name: true } }),
    prisma.inspectionTemplate.findFirst({ where: { id: d.templateId, companyId } }),
    d.guardId ? prisma.guard.findFirst({ where: { id: d.guardId, companyId }, select: { id: true, firstName: true, lastName: true } }) : null,
    d.shiftId ? prisma.shift.findFirst({ where: { id: d.shiftId, siteId: d.siteId, site: { companyId } }, select: { id: true, guardId: true } }) : null,
  ]);
  if (!site) return { ok: false, status: 404, message: "That location wasn't found." };
  if (!template) return { ok: false, status: 404, message: "That checklist wasn't found." };
  if (d.guardId && !guard) return { ok: false, status: 404, message: "That staff member wasn't found." };
  if (d.shiftId && !shift) return { ok: false, status: 404, message: "That shift wasn't found at this location." };

  const items = parseItems(template.items);
  const known = new Set(items.map((i) => i.id));
  const answers: Answers = Object.fromEntries(Object.entries(d.answers).filter(([k]) => known.has(k)));
  const problems = validateAnswers(items, answers);
  if (problems.length) return { ok: false, status: 400, message: problems[0] };

  const photos = [];
  for (const p of d.photos) {
    const decoded = decodePhoto(p.dataUrl);
    if (!decoded) return { ok: false, status: 400, message: "A photo couldn't be used. Use a JPEG, PNG or WebP under 2 MB." };
    photos.push({ mime: decoded.mime, size: decoded.data.length, data: decoded.data, itemId: p.itemId && known.has(p.itemId) ? p.itemId : null });
  }

  const s = scoreInspection(items, answers);
  const completedAt = d.completedAt ? new Date(d.completedAt) : now;
  // A phone's clock can be off; never record an inspection in the future.
  const done = completedAt > now ? now : completedAt;
  const startedAt = d.startedAt ? new Date(d.startedAt) : done;

  let created;
  try {
    created = await prisma.inspection.create({
      data: {
        companyId,
        siteId: site.id,
        templateId: template.id,
        templateName: template.name,
        items: items as unknown as Prisma.InputJsonValue,
        supervisorGuardId: inspector.kind === "guard" ? inspector.guardId : null,
        adminUserId: inspector.kind === "admin" ? inspector.userId : null,
        inspectorName: inspector.name,
        guardId: guard?.id ?? shift?.guardId ?? null,
        shiftId: shift?.id ?? null,
        startedAt: startedAt > done ? done : startedAt,
        completedAt: done,
        answers: answers as unknown as Prisma.InputJsonValue,
        score: s.score,
        result: s.result,
        criticalFailed: s.criticalFailed,
        notes: d.notes || null,
        lat: d.lat ?? null,
        lng: d.lng ?? null,
        clientOpId: d.clientOpId ?? null,
        photos: { create: photos },
        actions: {
          create: d.actions.map((a) => ({ companyId, text: a.text, assignee: a.assignee || null, dueDate: dateOnly(a.dueDate), itemId: a.itemId && known.has(a.itemId) ? a.itemId : null })),
        },
      },
    });
  } catch (e) {
    // Two copies of the same offline submission arriving at once.
    if ((e as { code?: string }).code === "P2002" && d.clientOpId) {
      const seen = await prisma.inspection.findUnique({ where: { companyId_clientOpId: { companyId, clientOpId: d.clientOpId } } });
      if (seen) return { ok: true, id: seen.id, duplicate: true, score: seen.score, result: seen.result, notified: 0 };
    }
    throw e;
  }

  let notified = 0;
  if (needsAlert(s)) {
    const phones = await alertPhones(companyId);
    const failedCritical = items.filter((i) => i.critical && s.failedItems.includes(i.id)).map((i) => i.text);
    const who = guard ? ` (${guard.firstName} ${guard.lastName})` : "";
    const body = `Vigilo: inspection ${s.result === "FAIL" ? "failed" : "flagged"} at ${site.name}${who}, score ${s.score}%` +
      `${failedCritical.length ? `. Critical: ${failedCritical.slice(0, 2).join("; ")}${failedCritical.length > 2 ? ` +${failedCritical.length - 2}` : ""}` : ""}` +
      `. By ${inspector.name}. ${publicBase()}/inspections?open=${created.id}`;
    for (const p of phones) if (await trySms(p, body)) notified++;
    if (phones.length) await prisma.inspection.update({ where: { id: created.id }, data: { notifiedAt: new Date() } });
  }
  return { ok: true, id: created.id, duplicate: false, score: s.score, result: s.result, notified };
}

export async function alertPhones(companyId: string): Promise<string[]> {
  const row = await prisma.setting.findUnique({ where: { companyId_key: { companyId, key: "attendance_alert_phones" } } });
  return (row?.value ?? "").split(",").map((p) => p.trim()).filter(Boolean);
}

// ---------------------------------------------------------------------------
// Staff app context: where a supervisor can inspect and who is on duty there
// ---------------------------------------------------------------------------

export async function supervisorContext(companyId: string, guardId: string, now: Date = new Date()) {
  await ensureStarterTemplates(companyId);
  const tz = await companyTz(companyId);
  const today = formatInTimeZone(now, tz, "yyyy-MM-dd");
  const { from, to } = periodBounds(today, today, tz);
  const [mine, sites, templates, onDuty, recent] = await Promise.all([
    prisma.shift.findMany({ where: { guardId, publishedAt: { not: null }, startAt: { lt: to }, endAt: { gt: from }, status: { notIn: ["CANCELLED", "REJECTED"] } }, select: { siteId: true } }),
    prisma.site.findMany({ where: { companyId, active: true }, select: { id: true, name: true, address: true }, orderBy: { name: "asc" } }),
    prisma.inspectionTemplate.findMany({ where: { companyId, active: true }, orderBy: { name: "asc" }, select: { id: true, name: true, items: true, updatedAt: true } }),
    // Clocked in right now (a clock-in within the last day that hasn't clocked out).
    prisma.shift.findMany({
      where: { site: { companyId }, clockInAt: { not: null, gte: new Date(now.getTime() - 24 * 3_600_000) }, clockOutAt: null, guardId: { not: null } },
      select: { id: true, siteId: true, clockInAt: true, guard: { select: { id: true, firstName: true, lastName: true } } },
    }),
    prisma.inspection.findMany({ where: { companyId, supervisorGuardId: guardId }, orderBy: { completedAt: "desc" }, take: 10, select: { id: true, siteId: true, templateName: true, completedAt: true, score: true, result: true } }),
  ]);
  const mySites = new Set(mine.map((s) => s.siteId));
  const siteName = new Map(sites.map((s) => [s.id, s.name]));
  return {
    sites: sites.map((s) => ({ ...s, rosteredToday: mySites.has(s.id) })).sort((a, b) => Number(b.rosteredToday) - Number(a.rosteredToday) || a.name.localeCompare(b.name)),
    templates: templates.map((t) => ({ id: t.id, name: t.name, items: parseItems(t.items), updatedAt: t.updatedAt })),
    onDuty: onDuty.filter((s) => s.guard && s.guard.id !== guardId).map((s) => ({ shiftId: s.id, siteId: s.siteId, guardId: s.guard!.id, name: `${s.guard!.firstName} ${s.guard!.lastName}`, clockInAt: s.clockInAt })),
    recent: recent.map((r) => ({ ...r, siteName: siteName.get(r.siteId) ?? "Location" })),
  };
}

// ---------------------------------------------------------------------------
// Console
// ---------------------------------------------------------------------------

export const inspectionListSelect = {
  id: true, siteId: true, templateId: true, templateName: true, inspectorName: true, supervisorGuardId: true, adminUserId: true, guardId: true,
  startedAt: true, completedAt: true, score: true, result: true, criticalFailed: true, notifiedAt: true, clientOpId: true,
  _count: { select: { photos: true } },
  actions: { select: { status: true, dueDate: true } },
} satisfies Prisma.InspectionSelect;

/** Inspections at a set of locations completed within local dates from..to. */
export async function inspectionsBetween(companyId: string, siteIds: string[] | null, from: string, to: string, tz: string) {
  const b = periodBounds(from, to, tz);
  return prisma.inspection.findMany({
    where: { companyId, ...(siteIds ? { siteId: { in: siteIds } } : {}), completedAt: { gte: b.from, lt: b.to } },
    select: inspectionListSelect,
    orderBy: { completedAt: "desc" },
  });
}

/** Staff app inspection routes: a signed-in guard flagged as a supervisor. */
export async function requireSupervisor(): Promise<{ error: Response } | { guardId: string; companyId: string; name: string }> {
  const auth = await requireGuard();
  if ("error" in auth) return auth;
  const g = await prisma.guard.findUnique({ where: { id: auth.guardId }, select: { isSupervisor: true, firstName: true, lastName: true } });
  if (!g?.isSupervisor) return { error: jsonError("Only supervisors can carry out inspections.", 403) };
  return { ...auth, name: `${g.firstName} ${g.lastName}` };
}

/** OPEN actions due before today (local) are overdue. */
export function actionOverdue(a: { status: string; dueDate: Date | null }, today: string): boolean {
  return a.status === "OPEN" && !!a.dueDate && a.dueDate.toISOString().slice(0, 10) < today;
}
