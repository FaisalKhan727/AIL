// HR rules shared by the console, the staff app, the reminder job and the
// unit tests. Pure: no database, no network.
//
// Deliberately not here: tax file numbers, bank account numbers, award
// classifications and pay rates. The first two are never stored (only the
// date each form was received); the award is free text the employer checks.
import { z } from "zod";
import { sniffMime } from "@/lib/messaging/attachments";

export const DAY_MS = 86_400_000;

// ---------------------------------------------------------------------------
// Access
// ---------------------------------------------------------------------------

/**
 * Who can open HR records. By default every owner and manager can; an owner
 * can restrict it to selected admins. Owners always keep access.
 */
export interface HrAccess { restricted: boolean; adminIds: string[] }
export const DEFAULT_HR_ACCESS: HrAccess = { restricted: false, adminIds: [] };
export const HR_ACCESS_KEY = "hr_access";

export function parseHrAccess(raw: string | null | undefined): HrAccess {
  if (!raw) return DEFAULT_HR_ACCESS;
  try {
    const v = JSON.parse(raw) as Partial<HrAccess>;
    return {
      restricted: v.restricted === true,
      adminIds: Array.isArray(v.adminIds) ? v.adminIds.filter((x): x is string => typeof x === "string").slice(0, 500) : [],
    };
  } catch {
    // A damaged setting fails closed: owners only.
    return { restricted: true, adminIds: [] };
  }
}

export function canAccessHr(admin: { id: string; role: string }, access: HrAccess): boolean {
  if (admin.role === "OWNER") return true;
  if (!access.restricted) return admin.role === "MANAGER";
  return access.adminIds.includes(admin.id);
}

// ---------------------------------------------------------------------------
// Documents
// ---------------------------------------------------------------------------

export const DOC_CATEGORIES = [
  { key: "CONTRACT", label: "Contract" },
  { key: "POLICY", label: "Policy" },
  { key: "ID", label: "Identification" },
  { key: "VISA", label: "Visa / right to work" },
  { key: "CERTIFICATE", label: "Certificate" },
  { key: "POLICE_CHECK", label: "Police check" },
  { key: "WARNING", label: "Warning letter" },
  { key: "OTHER", label: "Other" },
] as const;
export type DocCategory = (typeof DOC_CATEGORIES)[number]["key"];
export const DOC_CATEGORY_KEYS = DOC_CATEGORIES.map((c) => c.key) as [DocCategory, ...DocCategory[]];
export const docCategoryLabel = (k: string) => DOC_CATEGORIES.find((c) => c.key === k)?.label ?? k;

export const DOC_MAX_BYTES = 10 * 1024 * 1024;
export const DOC_TYPES = ["application/pdf", "image/jpeg", "image/png", "image/webp"] as const;

export type UploadCheck = { ok: true; mime: (typeof DOC_TYPES)[number] } | { ok: false; error: string };

/** The type comes from the file's first bytes, never from its name or the browser's claim. */
export function checkUpload(buf: Uint8Array): UploadCheck {
  if (buf.length === 0) return { ok: false, error: "The file is empty." };
  if (buf.length > DOC_MAX_BYTES) return { ok: false, error: "Files can be up to 10 MB." };
  const mime = sniffMime(buf);
  if (!mime || !(DOC_TYPES as readonly string[]).includes(mime)) return { ok: false, error: "Upload a PDF or a photo (JPEG, PNG or WebP)." };
  return { ok: true, mime: mime as (typeof DOC_TYPES)[number] };
}

/** 30 days, the same window the dashboard uses for "expiring". */
export const DOC_EXPIRING_DAYS = 30;

export function daysUntil(date: Date | string | null | undefined, now: Date = new Date()): number | null {
  if (!date) return null;
  const e = typeof date === "string" ? new Date(date) : date;
  if (Number.isNaN(e.getTime())) return null;
  const a = Date.UTC(e.getUTCFullYear(), e.getUTCMonth(), e.getUTCDate());
  const b = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  return Math.round((a - b) / DAY_MS);
}

export type ExpiryState = "EXPIRED" | "EXPIRING" | "CURRENT" | null;
export function expiryState(date: Date | string | null | undefined, now: Date = new Date()): ExpiryState {
  const d = daysUntil(date, now);
  if (d === null) return null;
  if (d < 0) return "EXPIRED";
  if (d <= DOC_EXPIRING_DAYS) return "EXPIRING";
  return "CURRENT";
}

const squash = (s: string) => s.trim().replace(/\s+/g, " ").toLowerCase();

/**
 * An employee acknowledges a document once, by typing their name. Only
 * documents shared with them that ask for it can be acknowledged.
 */
export function acknowledgementError(
  doc: { visibleToEmployee: boolean; requiresAcknowledgement: boolean; acknowledgedAt: Date | string | null },
  typedName: string,
  employee: { firstName: string; lastName: string },
): string | null {
  if (!doc.visibleToEmployee || !doc.requiresAcknowledgement) return "This document doesn't need acknowledging.";
  if (doc.acknowledgedAt) return "You've already acknowledged this document.";
  if (squash(typedName) !== squash(`${employee.firstName} ${employee.lastName}`)) return `Type your full name (${employee.firstName} ${employee.lastName}) to acknowledge.`;
  return null;
}

// ---------------------------------------------------------------------------
// Onboarding paperwork
// ---------------------------------------------------------------------------

export interface PaperworkItem { key: string; label: string; hint?: string; casualOnly?: boolean }

export const PAPERWORK: PaperworkItem[] = [
  { key: "TFN_DECLARATION", label: "TFN declaration received", hint: "Record the date only. The tax file number itself belongs in payroll, never here." },
  { key: "SUPER_CHOICE", label: "Super choice form received" },
  { key: "BANK_DETAILS", label: "Bank details form received", hint: "Record the date only. Account numbers belong in payroll." },
  { key: "FWIS", label: "Fair Work Information Statement provided", hint: "Give it to every new employee before or as soon as possible after they start." },
  { key: "CEIS", label: "Casual Employment Information Statement provided", hint: "For casual employees.", casualOnly: true },
  { key: "CONTRACT", label: "Employment contract signed" },
  { key: "POLICE_CHECK", label: "Police check sighted" },
  { key: "RIGHT_TO_WORK", label: "Right to work checked", hint: "Citizenship, residency or visa. Record a visa's expiry below for a reminder." },
];

export type Paperwork = Record<string, { at: string; by: string }>;

export function parsePaperwork(raw: unknown): Paperwork {
  const out: Paperwork = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  for (const item of PAPERWORK) {
    const v = (raw as Record<string, unknown>)[item.key] as { at?: unknown; by?: unknown } | undefined;
    if (v && typeof v.at === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v.at)) out[item.key] = { at: v.at, by: typeof v.by === "string" ? v.by : "" };
  }
  return out;
}

export const paperworkFor = (employmentType: string) => PAPERWORK.filter((p) => !p.casualOnly || employmentType === "CASUAL");

// ---------------------------------------------------------------------------
// Checklists
// ---------------------------------------------------------------------------

export type ChecklistKind = "ONBOARDING" | "OFFBOARDING";
export interface ChecklistTemplateItem { key: string; label: string; dueDays: number | null; casualOnly?: boolean }
export type ChecklistTemplates = Record<ChecklistKind, ChecklistTemplateItem[]>;
export const CHECKLIST_KEY = "hr_checklists";

export const DEFAULT_CHECKLISTS: ChecklistTemplates = {
  ONBOARDING: [
    { key: "CONTRACT_SIGNED", label: "Employment contract signed", dueDays: 0 },
    { key: "TFN_DECLARATION", label: "TFN declaration received", dueDays: 7 },
    { key: "SUPER_CHOICE", label: "Super choice form received", dueDays: 7 },
    { key: "BANK_DETAILS", label: "Bank details received", dueDays: 7 },
    { key: "FWIS", label: "Fair Work Information Statement provided", dueDays: 0 },
    { key: "CEIS", label: "Casual Employment Information Statement provided", dueDays: 0, casualOnly: true },
    { key: "LICENCE_VERIFIED", label: "Security licence verified", dueDays: 0 },
    { key: "INDUCTION_PASSED", label: "Induction training passed", dueDays: 14 },
    { key: "UNIFORM_ISSUED", label: "Uniform issued", dueDays: 7 },
    { key: "APP_INSTALLED", label: "Staff app installed", dueDays: 3 },
  ],
  OFFBOARDING: [
    { key: "FINAL_PAY", label: "Final pay processed", dueDays: 7 },
    { key: "EQUIPMENT_RETURNED", label: "Uniform, keys and equipment returned", dueDays: 7 },
    { key: "ACCESS_REVOKED", label: "Access revoked (app sign-ins end automatically when deactivated)", dueDays: 0 },
    { key: "EXIT_INTERVIEW", label: "Exit interview", dueDays: 14 },
    { key: "SEPARATION_CERTIFICATE", label: "Separation certificate issued, if requested", dueDays: 14 },
  ],
};

const templateItemSchema = z.object({
  key: z.string().trim().regex(/^[A-Z0-9_]{2,40}$/),
  label: z.string().trim().min(2).max(120),
  dueDays: z.number().int().min(0).max(365).nullable(),
  casualOnly: z.boolean().optional(),
});
export const checklistTemplatesSchema = z.object({
  ONBOARDING: z.array(templateItemSchema).max(40),
  OFFBOARDING: z.array(templateItemSchema).max(40),
}).refine((t) => (["ONBOARDING", "OFFBOARDING"] as const).every((k) => new Set(t[k].map((i) => i.key)).size === t[k].length), "Each item needs its own key");

export function parseChecklists(raw: string | null | undefined): ChecklistTemplates {
  if (!raw) return DEFAULT_CHECKLISTS;
  try {
    const r = checklistTemplatesSchema.safeParse(JSON.parse(raw));
    return r.success ? r.data : DEFAULT_CHECKLISTS;
  } catch {
    return DEFAULT_CHECKLISTS;
  }
}

/** The rows to create when a checklist is started for an employee. */
export function checklistItemsFor(template: ChecklistTemplateItem[], employmentType: string, from: Date) {
  const base = Date.UTC(from.getUTCFullYear(), from.getUTCMonth(), from.getUTCDate());
  return template
    .filter((t) => !t.casualOnly || employmentType === "CASUAL")
    .map((t, i) => ({ key: t.key, label: t.label, position: i, dueAt: t.dueDays === null ? null : new Date(base + t.dueDays * DAY_MS) }));
}

export function checklistProgress(items: { completedAt: Date | string | null; dueAt: Date | string | null }[], now: Date = new Date()) {
  const done = items.filter((i) => i.completedAt).length;
  const overdue = items.filter((i) => !i.completedAt && i.dueAt && (daysUntil(i.dueAt, now) ?? 0) < 0).length;
  return { done, total: items.length, overdue, complete: items.length > 0 && done === items.length };
}

// ---------------------------------------------------------------------------
// Conduct notes
// ---------------------------------------------------------------------------

export const NOTE_KINDS = [
  { key: "NOTE", label: "Note" },
  { key: "COMMENDATION", label: "Commendation" },
  { key: "WARNING", label: "Warning" },
] as const;
export const WARNING_LEVELS = [
  { key: "VERBAL", label: "Verbal warning" },
  { key: "WRITTEN", label: "Written warning" },
  { key: "FINAL", label: "Final warning" },
] as const;

// ---------------------------------------------------------------------------
// Leave balances (an estimate; payroll is the source of truth)
// ---------------------------------------------------------------------------

export const LEAVE_KEY = "hr_leave";
export const LEAVE_TYPES = ["ANNUAL", "PERSONAL"] as const;
export type LeaveType = (typeof LEAVE_TYPES)[number];
export type EmploymentType = "FULL_TIME" | "PART_TIME" | "CASUAL";

export const NES_LEAVE_NOTE =
  "The National Employment Standards give full-time employees 4 weeks' annual leave and 10 days' personal/carer's leave a year, pro rata for part-time employees; casual employees don't get paid annual or personal leave. Your award or agreement may give more. These balances are an estimate: payroll remains the source of truth.";

/** Hours of leave per ordinary hour worked: 4 weeks in 52, and 10 days (2 weeks) in 52. */
export const NES_RATES = { annual: 4 / 52, personal: 2 / 52 };

export interface LeaveSettings {
  /** Show balances in the console and the staff app. */
  enabled: boolean;
  /** Add accrual from approved worked hours after the opening balance. */
  accrueFromHours: boolean;
  /** Hours of leave per hour worked, per employment type. Casuals are always 0. */
  rates: Record<"FULL_TIME" | "PART_TIME", { annual: number; personal: number }>;
}

export const DEFAULT_LEAVE: LeaveSettings = {
  enabled: false,
  accrueFromHours: false,
  rates: { FULL_TIME: { ...NES_RATES }, PART_TIME: { ...NES_RATES } },
};

const rate = z.number().min(0).max(1);
export const leaveSettingsSchema = z.object({
  enabled: z.boolean(),
  accrueFromHours: z.boolean(),
  rates: z.object({
    FULL_TIME: z.object({ annual: rate, personal: rate }),
    PART_TIME: z.object({ annual: rate, personal: rate }),
  }),
});

export function parseLeaveSettings(raw: string | null | undefined): LeaveSettings {
  if (!raw) return DEFAULT_LEAVE;
  try {
    const r = leaveSettingsSchema.safeParse(JSON.parse(raw));
    return r.success ? r.data : DEFAULT_LEAVE;
  } catch {
    return DEFAULT_LEAVE;
  }
}

const r2 = (n: number) => Math.round(n * 100) / 100;

/** Monday (UTC date) of the week a date falls in, as yyyy-MM-dd. */
function weekKey(d: Date): string {
  const day = (d.getUTCDay() + 6) % 7;
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - day)).toISOString().slice(0, 10);
}

/**
 * Leave accrued from worked hours. Hours over the standard week are treated
 * as overtime and don't accrue (leave accrues on ordinary hours).
 */
export function accruedHours(worked: { date: Date; hours: number }[], perHour: number, weeklyCap: number | null): number {
  if (perHour <= 0) return 0;
  const weeks = new Map<string, number>();
  for (const w of worked) if (w.hours > 0) weeks.set(weekKey(w.date), (weeks.get(weekKey(w.date)) ?? 0) + w.hours);
  let total = 0;
  for (const h of Array.from(weeks.values())) total += weeklyCap && weeklyCap > 0 ? Math.min(h, weeklyCap) : h;
  return r2(total * perHour);
}

/** Weekdays (Mon–Fri) in an inclusive date range, from `from` onwards. */
export function weekdaysBetween(start: Date, end: Date, from?: Date | null): number {
  let n = 0;
  const lo = from && from > start ? from : start;
  const a = Date.UTC(lo.getUTCFullYear(), lo.getUTCMonth(), lo.getUTCDate());
  const b = Date.UTC(end.getUTCFullYear(), end.getUTCMonth(), end.getUTCDate());
  for (let t = a; t <= b; t += DAY_MS) {
    const d = new Date(t).getUTCDay();
    if (d !== 0 && d !== 6) n++;
  }
  return n;
}

const LEAVE_REQUEST_TYPE: Record<LeaveType, string> = { ANNUAL: "ANNUAL", PERSONAL: "PERSONAL" };

/** Hours of approved leave of a type taken on or after `from` (a day is the standard week / 5). */
export function leaveTakenHours(
  requests: { type: string; status: string; startDate: Date; endDate: Date }[],
  type: LeaveType,
  from: Date | null,
  hoursPerDay: number,
): number {
  return r2(
    requests
      .filter((r) => r.status === "APPROVED" && r.type === LEAVE_REQUEST_TYPE[type])
      .reduce((n, r) => n + weekdaysBetween(r.startDate, r.endDate, from) * hoursPerDay, 0),
  );
}

export interface LeaveBalanceResult {
  type: LeaveType;
  /** False for casuals: no paid annual or personal leave under the NES. */
  applies: boolean;
  /** False when there's nothing to work from (no opening balance and no accrual start). */
  known: boolean;
  opening: number | null;
  asAt: string | null;
  accrued: number;
  taken: number;
  balance: number | null;
  /** Shown beside the figure. */
  note: string;
}

export const DEFAULT_STANDARD_HOURS = 38;

export function leaveBalance(input: {
  type: LeaveType;
  employmentType: string;
  settings: LeaveSettings;
  opening: { hours: number; asAt: Date } | null;
  /** Used as the accrual start when there's no opening balance. */
  startDate: Date | null;
  standardHours: number | null;
  worked: { date: Date; hours: number }[];
  requests: { type: string; status: string; startDate: Date; endDate: Date }[];
}): LeaveBalanceResult {
  const { type, employmentType, settings, opening } = input;
  const base = { type, opening: opening ? r2(opening.hours) : null, asAt: opening ? opening.asAt.toISOString().slice(0, 10) : null, accrued: 0, taken: 0 };
  if (employmentType === "CASUAL") {
    return { ...base, applies: false, known: false, balance: null, note: "Casual employees don't accrue paid annual or personal/carer's leave." };
  }
  const from = opening?.asAt ?? (settings.accrueFromHours ? input.startDate : null);
  if (!from) return { ...base, applies: true, known: false, balance: null, note: "No opening balance recorded." };
  const std = input.standardHours && input.standardHours > 0 ? input.standardHours : DEFAULT_STANDARD_HOURS;
  const rates = settings.rates[employmentType === "PART_TIME" ? "PART_TIME" : "FULL_TIME"];
  const perHour = type === "ANNUAL" ? rates.annual : rates.personal;
  const accrued = settings.accrueFromHours ? accruedHours(input.worked.filter((w) => w.date >= from), perHour, std) : 0;
  const taken = leaveTakenHours(input.requests, type, from, std / 5);
  const balance = r2((opening?.hours ?? 0) + accrued - taken);
  const note = settings.accrueFromHours
    ? `Estimate: ${opening ? "opening balance" : "from the start date"} plus accrual on approved worked hours, less approved leave.`
    : "Estimate: opening balance less approved leave since then.";
  return { ...base, applies: true, known: true, accrued, taken, balance, note };
}

// ---------------------------------------------------------------------------
// Expiry reminders (visas and documents)
// ---------------------------------------------------------------------------

/** Days before expiry when a reminder goes out; 0 is the day it lapses. */
export const HR_ALERT_THRESHOLDS = [60, 30, 14, 0] as const;

/** The tightest threshold crossed and not yet sent, else null. Mirrors lib/licences.ts dueAlertThreshold. */
export function dueReminder(daysLeft: number | null, lastAlertDays: number | null): number | null {
  if (daysLeft === null || daysLeft < -7) return null; // a long-lapsed record isn't chased by text
  let due: number | null = null;
  for (const t of HR_ALERT_THRESHOLDS) if (daysLeft <= t) due = t;
  if (due === null) return null;
  if (lastAlertDays !== null && lastAlertDays <= due) return null;
  return due;
}

export interface ReminderCandidate { id: string; kind: "VISA" | "DOCUMENT"; expiry: Date; lastAlertDays: number | null; guardActive: boolean }

/** Which records are due a reminder today, and at which threshold. */
export function selectReminders<T extends ReminderCandidate>(items: T[], now: Date = new Date()): (T & { threshold: number; daysLeft: number })[] {
  const out: (T & { threshold: number; daysLeft: number })[] = [];
  for (const i of items) {
    if (!i.guardActive) continue;
    const daysLeft = daysUntil(i.expiry, now);
    const threshold = dueReminder(daysLeft, i.lastAlertDays);
    if (threshold !== null && daysLeft !== null) out.push({ ...i, threshold, daysLeft });
  }
  return out;
}

const auDay = (d: Date) => `${String(d.getUTCDate()).padStart(2, "0")}/${String(d.getUTCMonth() + 1).padStart(2, "0")}/${d.getUTCFullYear()}`;
const whenText = (daysLeft: number, d: Date) => (daysLeft < 0 ? `expired on ${auDay(d)}` : daysLeft === 0 ? "expires today" : `expires in ${daysLeft} day${daysLeft === 1 ? "" : "s"} (${auDay(d)})`);

export function employeeReminderText(firstName: string, what: string, expiry: Date, daysLeft: number, company: string): string {
  return `Hi ${firstName}, your ${what} on file with ${company} ${whenText(daysLeft, expiry)}. Please send the office an updated copy.`;
}

export function managerReminderText(employee: string, what: string, expiry: Date, daysLeft: number): string {
  return `Vigilo: ${employee}'s ${what} ${whenText(daysLeft, expiry)}. Review it under Employees.`;
}

// ---------------------------------------------------------------------------
// Employee list export
// ---------------------------------------------------------------------------

/** Quoted CSV cell; formulas are neutralised so a name can't run in a spreadsheet. */
export const csvCell = (v: unknown) => {
  const s = v == null ? "" : String(v);
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return `"${safe.replace(/"/g, '""')}"`;
};

export const toCsv = (head: string[], rows: unknown[][]) => [head, ...rows].map((r) => r.map(csvCell).join(",")).join("\r\n") + "\r\n";

// ---------------------------------------------------------------------------
// Emergency contacts
// ---------------------------------------------------------------------------

export const emergencyContactSchema = z.object({
  name: z.string().trim().min(1, "Name is required").max(120),
  relationship: z.string().trim().max(60).optional().nullable().transform((v) => v || null),
  phone: z.string().trim().min(6, "Phone is required").max(30),
  email: z.string().trim().email().max(200).optional().nullable().or(z.literal("").transform(() => null)).transform((v) => v || null),
});
export const emergencyContactsSchema = z.object({ contacts: z.array(emergencyContactSchema).max(5, "Up to 5 contacts") });

/**
 * The legacy single contact on Guard, as a list entry. Same rule as the SQL
 * in migration 20261205100000_hr: anything with a name or a phone is kept.
 */
export function legacyEmergencyContact(g: { emergencyName: string | null; emergencyPhone: string | null; emergencyRelation: string | null }) {
  const name = g.emergencyName?.trim() || null;
  const phone = g.emergencyPhone?.trim() || null;
  if (!name && !phone) return null;
  return { name: name ?? "Emergency contact", relationship: g.emergencyRelation?.trim() || null, phone: phone ?? "", position: 0 };
}
