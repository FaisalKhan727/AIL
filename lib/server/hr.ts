// Server side of HR: the access gate for HR routes, company HR settings,
// checklists, leave balances, emergency contacts and expiry reminders.
// Rules live in lib/hr.ts.
import { NextResponse } from "next/server";
import { z } from "zod";
import type { Guard, Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { requireAdmin, type AdminAuth } from "@/lib/api";
import { guardCompliance } from "@/lib/licences";
import { enqueueMany } from "@/lib/jobs";
import { audit } from "@/lib/server/audit";
import {
  CHECKLIST_KEY, DOC_EXPIRING_DAYS, HR_ACCESS_KEY, LEAVE_KEY, LEAVE_TYPES,
  canAccessHr, checklistItemsFor, docCategoryLabel, employeeReminderText, legacyEmergencyContact, leaveBalance,
  managerReminderText, parseChecklists, parseHrAccess, parseLeaveSettings, parsePaperwork, selectReminders,
  type ChecklistKind, type HrAccess,
} from "@/lib/hr";

export const HR_DENIED_MESSAGE = "HR records are restricted. Ask an owner to give you HR access.";
const notFound = () => NextResponse.json({ error: "not found" }, { status: 404 });
const denied = () => NextResponse.json({ error: HR_DENIED_MESSAGE, code: "hr_access_required" }, { status: 403 });

async function settingValue(companyId: string, key: string): Promise<string | null> {
  return (await prisma.setting.findUnique({ where: { companyId_key: { companyId, key } } }))?.value ?? null;
}

export async function putSetting(companyId: string, key: string, value: string) {
  await prisma.setting.upsert({ where: { companyId_key: { companyId, key } }, update: { value }, create: { companyId, key, value } });
}

export const getHrAccess = async (companyId: string): Promise<HrAccess> => parseHrAccess(await settingValue(companyId, HR_ACCESS_KEY));
export const getLeaveSettings = async (companyId: string) => parseLeaveSettings(await settingValue(companyId, LEAVE_KEY));
export const getChecklists = async (companyId: string) => parseChecklists(await settingValue(companyId, CHECKLIST_KEY));

export async function hasHrAccess(auth: Pick<AdminAuth, "userId" | "role" | "companyId">): Promise<boolean> {
  return canAccessHr({ id: auth.userId, role: auth.role }, await getHrAccess(auth.companyId));
}

export const actorName = (auth: AdminAuth) => auth.session.user?.name || auth.session.user?.email || "Admin";

/**
 * Admin routes about one employee. The employee must belong to the admin's
 * company (otherwise 404, whatever the HR settings), and with `hr` the admin
 * needs HR access (otherwise 403).
 */
export async function requireEmployee(guardId: string, opts: { hr: boolean }): Promise<{ error: NextResponse } | { auth: AdminAuth; guard: Guard }> {
  const auth = await requireAdmin();
  if ("error" in auth) return auth;
  const guard = await prisma.guard.findFirst({ where: { id: guardId, companyId: auth.companyId } });
  if (!guard) return { error: notFound() };
  if (opts.hr && !(await hasHrAccess(auth))) return { error: denied() };
  return { auth, guard };
}

/** An HR record found by its own id (document, note, checklist item), in the admin's company, with HR access. */
export async function requireHrRecord<T extends { companyId: string }>(find: (companyId: string) => Promise<T | null>): Promise<{ error: NextResponse } | { auth: AdminAuth; record: T }> {
  const auth = await requireAdmin();
  if ("error" in auth) return auth;
  const record = await find(auth.companyId);
  if (!record || record.companyId !== auth.companyId) return { error: notFound() };
  if (!(await hasHrAccess(auth))) return { error: denied() };
  return { auth, record };
}

/** HR settings and company-wide HR lists. */
export async function requireHr(): Promise<{ error: NextResponse } | AdminAuth> {
  const auth = await requireAdmin();
  if ("error" in auth) return auth;
  if (!(await hasHrAccess(auth))) return { error: denied() };
  return auth;
}

export const dateOnly = (s: string | null | undefined): Date | null => (s ? new Date(`${s}T00:00:00.000Z`) : null);
export const ymd = (d: Date | null | undefined): string | null => (d ? d.toISOString().slice(0, 10) : null);

// ---------------------------------------------------------------------------
// Emergency contacts
// ---------------------------------------------------------------------------

/**
 * The employee's contacts. A record still carrying only the legacy single
 * contact (written after the migration by an older code path) is moved
 * across on first read.
 */
export async function emergencyContacts(guard: Pick<Guard, "id" | "companyId" | "emergencyName" | "emergencyPhone" | "emergencyRelation">) {
  const rows = await prisma.emergencyContact.findMany({ where: { guardId: guard.id }, orderBy: [{ position: "asc" }, { createdAt: "asc" }] });
  if (rows.length) return rows;
  const legacy = legacyEmergencyContact(guard);
  if (!legacy) return rows;
  return [await prisma.emergencyContact.create({ data: { companyId: guard.companyId, guardId: guard.id, ...legacy } })];
}

export async function replaceEmergencyContacts(guard: Pick<Guard, "id" | "companyId">, contacts: { name: string; relationship: string | null; phone: string; email: string | null }[]) {
  await prisma.$transaction([
    prisma.emergencyContact.deleteMany({ where: { guardId: guard.id } }),
    prisma.emergencyContact.createMany({ data: contacts.map((c, i) => ({ ...c, companyId: guard.companyId, guardId: guard.id, position: i })) }),
    // The legacy columns would otherwise bring a deleted contact back on read.
    prisma.guard.update({ where: { id: guard.id }, data: { emergencyName: null, emergencyPhone: null, emergencyRelation: null } }),
  ]);
  return prisma.emergencyContact.findMany({ where: { guardId: guard.id }, orderBy: { position: "asc" } });
}

// ---------------------------------------------------------------------------
// Checklists
// ---------------------------------------------------------------------------

export async function startChecklist(guard: Pick<Guard, "id" | "companyId" | "employmentType" | "active">, kind: ChecklistKind, from: Date = new Date()) {
  const templates = await getChecklists(guard.companyId);
  const items = checklistItemsFor(templates[kind], guard.employmentType, from);
  const r = await prisma.hrChecklistItem.createMany({
    data: items.map((i) => ({ ...i, companyId: guard.companyId, guardId: guard.id, kind })),
    skipDuplicates: true,
  });
  // Deactivating already signed them out of the app.
  if (kind === "OFFBOARDING" && !guard.active) {
    await prisma.hrChecklistItem.updateMany({ where: { guardId: guard.id, kind, key: "ACCESS_REVOKED", completedAt: null }, data: { completedAt: new Date(), completedBy: "System: employee deactivated" } });
  }
  return r.count;
}

/**
 * Onboarding items Vigilo can see are done: paperwork dates recorded on the
 * HR record, a verified licence, a passed induction course, an acknowledged
 * contract, the staff app signed in. Ticked with "System" as who.
 */
export async function syncDetectedItems(guardId: string): Promise<void> {
  const open = await prisma.hrChecklistItem.findMany({ where: { guardId, kind: "ONBOARDING", completedAt: null }, select: { id: true, key: true } });
  if (!open.length) return;
  const keys = new Set(open.map((o) => o.key));
  const [profile, licences, induction, contract, app] = await Promise.all([
    prisma.employeeProfile.findUnique({ where: { guardId }, select: { paperwork: true } }),
    keys.has("LICENCE_VERIFIED") ? prisma.licence.findMany({ where: { guardId }, select: { type: true, expiryDate: true, verification: true } }) : Promise.resolve([]),
    keys.has("INDUCTION_PASSED") ? prisma.enrollment.findFirst({ where: { guardId, status: "PASSED", course: { OR: [{ title: { contains: "induction", mode: "insensitive" } }, { category: { contains: "induction", mode: "insensitive" } }] } }, select: { id: true } }) : Promise.resolve(null),
    keys.has("CONTRACT_SIGNED") ? prisma.employeeDocument.findFirst({ where: { guardId, category: "CONTRACT", acknowledgedAt: { not: null } }, select: { id: true } }) : Promise.resolve(null),
    keys.has("APP_INSTALLED") ? prisma.mobileSession.findFirst({ where: { guardId }, select: { id: true } }) : Promise.resolve(null),
  ]);
  const paper = parsePaperwork(profile?.paperwork);
  const detected = new Map<string, string>();
  for (const k of ["TFN_DECLARATION", "SUPER_CHOICE", "BANK_DETAILS", "FWIS", "CEIS"]) if (paper[k]) detected.set(k, `System: recorded ${paper[k].at}`);
  if (paper.CONTRACT || contract) detected.set("CONTRACT_SIGNED", contract ? "System: contract acknowledged" : `System: recorded ${paper.CONTRACT.at}`);
  if (licences.length && guardCompliance(licences).level !== "block") detected.set("LICENCE_VERIFIED", "System: licence verified");
  if (induction) detected.set("INDUCTION_PASSED", "System: induction passed");
  if (app) detected.set("APP_INSTALLED", "System: signed in to the app");
  const now = new Date();
  for (const o of open) {
    const by = detected.get(o.key);
    if (by) await prisma.hrChecklistItem.update({ where: { id: o.id }, data: { completedAt: now, completedBy: by } });
  }
}

// ---------------------------------------------------------------------------
// Leave balances
// ---------------------------------------------------------------------------

const H = 3_600_000;

export async function leaveBalancesFor(guard: Pick<Guard, "id" | "companyId" | "employmentType">) {
  const settings = await getLeaveSettings(guard.companyId);
  const [openings, profile, requests] = await Promise.all([
    prisma.leaveBalance.findMany({ where: { guardId: guard.id } }),
    prisma.employeeProfile.findUnique({ where: { guardId: guard.id }, select: { startDate: true, standardHours: true } }),
    prisma.leaveRequest.findMany({ where: { guardId: guard.id, status: "APPROVED" }, select: { type: true, status: true, startDate: true, endDate: true } }),
  ]);
  const froms = openings.map((o) => o.asAt).concat(profile?.startDate ? [profile.startDate] : []);
  const earliest = froms.length ? new Date(Math.min(...froms.map((d) => d.getTime()))) : null;
  // Approved timesheets only: worked (or confirmed) shifts an admin approved.
  const shifts = settings.accrueFromHours && earliest && guard.employmentType !== "CASUAL"
    ? await prisma.shift.findMany({
        where: { guardId: guard.id, tsStatus: "APPROVED", status: { in: ["WORKED", "CONFIRMED"] }, startAt: { gte: earliest } },
        select: { startAt: true, endAt: true, workedStart: true, workedEnd: true, breakMins: true },
      })
    : [];
  const worked = shifts.map((s) => {
    const start = s.workedStart ?? s.startAt, end = s.workedEnd ?? s.endAt;
    return { date: start, hours: Math.max(0, (end.getTime() - start.getTime()) / H - s.breakMins / 60) };
  });
  const balances = LEAVE_TYPES.map((type) => {
    const o = openings.find((x) => x.type === type);
    return leaveBalance({
      type, employmentType: guard.employmentType, settings,
      opening: o ? { hours: Number(o.openingHours), asAt: o.asAt } : null,
      startDate: profile?.startDate ?? null,
      standardHours: profile?.standardHours ? Number(profile.standardHours) : null,
      worked, requests,
    });
  });
  return { enabled: settings.enabled, accrueFromHours: settings.accrueFromHours, balances };
}

// ---------------------------------------------------------------------------
// Expiry: dashboard, compliance and reminders
// ---------------------------------------------------------------------------

/** Visas and employee documents that are expired or expire within 30 days (active employees). */
export async function expiringHrItems(companyId: string, now: Date = new Date()) {
  const horizon = new Date(now.getTime() + (DOC_EXPIRING_DAYS + 1) * 86_400_000);
  const [docs, visas] = await Promise.all([
    prisma.employeeDocument.findMany({
      where: { companyId, expiryDate: { not: null, lte: horizon }, guard: { active: true } },
      select: { id: true, title: true, category: true, expiryDate: true, guardId: true, guard: { select: { firstName: true, lastName: true } } },
      orderBy: { expiryDate: "asc" },
      take: 500,
    }),
    prisma.employeeProfile.findMany({
      where: { companyId, visaExpiry: { not: null, lte: horizon }, guard: { active: true } },
      select: { guardId: true, visaType: true, visaExpiry: true, guard: { select: { firstName: true, lastName: true } } },
      orderBy: { visaExpiry: "asc" },
      take: 500,
    }),
  ]);
  return [
    ...visas.map((v) => ({ id: `visa:${v.guardId}`, kind: "VISA" as const, label: v.visaType ? `Visa (${v.visaType})` : "Visa", expiryDate: ymd(v.visaExpiry)!, guardId: v.guardId, guardName: `${v.guard.firstName} ${v.guard.lastName}` })),
    ...docs.map((d) => ({ id: d.id, kind: "DOCUMENT" as const, label: `${docCategoryLabel(d.category)}: ${d.title}`, expiryDate: ymd(d.expiryDate)!, guardId: d.guardId, guardName: `${d.guard.firstName} ${d.guard.lastName}` })),
  ].sort((a, b) => a.expiryDate.localeCompare(b.expiryDate));
}

/** Counts for the dashboard action centre. */
export async function hrActionCounts(companyId: string, now: Date = new Date()) {
  const items = await expiringHrItems(companyId, now);
  const today = now.toISOString().slice(0, 10);
  const overdueOnboarding = await prisma.guard.count({
    where: { companyId, active: true, hrChecklist: { some: { kind: "ONBOARDING", completedAt: null, dueAt: { lt: new Date(`${today}T00:00:00.000Z`) } } } },
  });
  return { expired: items.filter((i) => i.expiryDate < today).length, expiring: items.filter((i) => i.expiryDate >= today).length, overdueOnboarding };
}

/**
 * Daily: text the employee and the company's alert phones about visas and
 * documents nearing expiry, at 60 / 30 / 14 / 0 days, once per threshold.
 * Texts go through the job queue. Companies that switch off compliance
 * reminders get none.
 */
export async function runHrReminders(now: Date = new Date()) {
  const optedOut = new Set((await prisma.setting.findMany({ where: { key: "compliance_reminders", value: "false" } })).map((s) => s.companyId));
  const horizon = new Date(now.getTime() + 61 * 86_400_000);
  const [docs, visas] = await Promise.all([
    prisma.employeeDocument.findMany({ where: { expiryDate: { not: null, lte: horizon } }, select: { id: true, companyId: true, title: true, category: true, expiryDate: true, lastAlertDays: true, guard: { select: { id: true, firstName: true, lastName: true, phone: true, active: true } } } }),
    prisma.employeeProfile.findMany({ where: { visaExpiry: { not: null, lte: horizon } }, select: { guardId: true, companyId: true, visaExpiry: true, visaLastAlertDays: true, guard: { select: { id: true, firstName: true, lastName: true, phone: true, active: true } } } }),
  ]);
  type Cand = { id: string; kind: "VISA" | "DOCUMENT"; expiry: Date; lastAlertDays: number | null; guardActive: boolean; companyId: string; what: string; guard: { id: string; firstName: string; lastName: string; phone: string } };
  const cands: Cand[] = [
    ...docs.map((d) => ({ id: d.id, kind: "DOCUMENT" as const, expiry: d.expiryDate!, lastAlertDays: d.lastAlertDays, guardActive: d.guard.active, companyId: d.companyId, what: `${docCategoryLabel(d.category).toLowerCase()} "${d.title}"`, guard: d.guard })),
    ...visas.map((v) => ({ id: v.guardId, kind: "VISA" as const, expiry: v.visaExpiry!, lastAlertDays: v.visaLastAlertDays, guardActive: v.guard.active, companyId: v.companyId, what: "visa", guard: v.guard })),
  ].filter((c) => !optedOut.has(c.companyId));
  const due = selectReminders(cands, now);
  if (!due.length) return { checked: cands.length, due: 0, queued: 0 };

  const companyIds = Array.from(new Set(due.map((d) => d.companyId)));
  const [phoneRows, nameRows, companies] = await Promise.all([
    prisma.setting.findMany({ where: { companyId: { in: companyIds }, key: { in: ["hr_reminder_phones", "attendance_alert_phones"] } } }),
    prisma.setting.findMany({ where: { companyId: { in: companyIds }, key: "company_name" } }),
    prisma.company.findMany({ where: { id: { in: companyIds } }, select: { id: true, name: true } }),
  ]);
  const managerPhones = (companyId: string) => {
    const own = phoneRows.find((r) => r.companyId === companyId && r.key === "hr_reminder_phones")?.value;
    const fallback = phoneRows.find((r) => r.companyId === companyId && r.key === "attendance_alert_phones")?.value;
    return (own || fallback || "").split(",").map((p) => p.trim()).filter(Boolean);
  };
  const companyName = (id: string) => nameRows.find((r) => r.companyId === id)?.value || companies.find((c) => c.id === id)?.name || "your employer";

  const jobs: Parameters<typeof enqueueMany>[0] = [];
  for (const d of due) {
    const tag = `hr-reminder:${d.kind}:${d.id}:${d.threshold}`;
    jobs.push({ kind: "sms.send", companyId: d.companyId, dedupeKey: `${tag}:employee`, payload: { to: d.guard.phone, guardId: d.guard.id, body: employeeReminderText(d.guard.firstName, d.what, d.expiry, d.daysLeft, companyName(d.companyId)) } });
    for (const p of managerPhones(d.companyId)) {
      jobs.push({ kind: "sms.send", companyId: d.companyId, dedupeKey: `${tag}:${p}`, payload: { to: p, body: managerReminderText(`${d.guard.firstName} ${d.guard.lastName}`, d.what, d.expiry, d.daysLeft) } });
    }
  }
  const queued = await enqueueMany(jobs);
  for (const d of due) {
    if (d.kind === "DOCUMENT") await prisma.employeeDocument.update({ where: { id: d.id }, data: { lastAlertDays: d.threshold } });
    else await prisma.employeeProfile.update({ where: { guardId: d.id }, data: { visaLastAlertDays: d.threshold } });
    await audit({
      companyId: d.companyId, actorType: "SYSTEM", actorName: "Vigilo", action: "hr.reminder_sent", targetType: "GUARD", targetId: d.guard.id,
      summary: `Expiry reminder (${d.threshold < 1 ? "expired" : `${d.threshold} days`}) for ${d.guard.firstName} ${d.guard.lastName}'s ${d.what}`,
      meta: { kind: d.kind, recordId: d.id, threshold: d.threshold }, ip: null, userAgent: null,
    });
  }
  return { checked: cands.length, due: due.length, queued };
}

// ---------------------------------------------------------------------------
// Conduct notes
// ---------------------------------------------------------------------------

export const noteSchema = z.object({
  kind: z.enum(["NOTE", "COMMENDATION", "WARNING"]),
  level: z.enum(["VERBAL", "WRITTEN", "FINAL"]).nullable().optional(),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Date must be yyyy-MM-dd"),
  title: z.string().trim().min(1, "Add a title").max(160),
  body: z.string().trim().max(5000).nullable().optional(),
  documentId: z.string().nullable().optional(),
});

type NoteRow = Prisma.HrNoteGetPayload<{ include: { document: { select: { id: true; title: true; mime: true } } } }>;
export function serialiseNote(n: NoteRow) {
  return { ...n, date: ymd(n.date) };
}

// ---------------------------------------------------------------------------
// Documents
// ---------------------------------------------------------------------------

/** Never select the bytes for lists. */
export const documentSelect = {
  id: true, companyId: true, guardId: true, category: true, title: true, fileName: true, mime: true, size: true,
  expiryDate: true, visibleToEmployee: true, requiresAcknowledgement: true, acknowledgedAt: true, acknowledgedName: true,
  uploadedBy: true, createdAt: true,
} satisfies Prisma.EmployeeDocumentSelect;
export type DocumentRow = Prisma.EmployeeDocumentGetPayload<{ select: typeof documentSelect }>;

export function serialiseDocument(d: DocumentRow) {
  return { ...d, categoryLabel: docCategoryLabel(d.category), expiryDate: ymd(d.expiryDate) };
}

/** Reads the multipart body of an upload; null file when none was sent. */
export async function readUpload(req: Request): Promise<{ form: FormData; file: { name: string; bytes: Uint8Array } | null } | { error: string; status: number }> {
  const len = Number(req.headers.get("content-length") || 0);
  if (len > 11 * 1024 * 1024) return { error: "Files can be up to 10 MB.", status: 413 };
  let form: FormData;
  try { form = await req.formData(); } catch { return { error: "Send the file as multipart/form-data.", status: 400 }; }
  const f = form.get("file");
  if (!f || typeof f === "string") return { form, file: null };
  return { form, file: { name: (f as File).name || "document", bytes: new Uint8Array(await (f as File).arrayBuffer()) } };
}

export function fileResponse(data: Uint8Array | Buffer, mime: string, name: string, download = false) {
  const safe = name.replace(/[^\w. -]+/g, "_").slice(0, 120) || "document";
  return new Response(new Uint8Array(data), {
    headers: {
      "content-type": mime,
      "content-disposition": `${download ? "attachment" : "inline"}; filename="${safe}"`,
      "cache-control": "private, no-store",
      "x-content-type-options": "nosniff",
    },
  });
}
