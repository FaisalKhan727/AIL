// Pure rules for what the client portal shows and for clients approving
// timesheets and querying hours. No database access here, so the API routes,
// the scheduled task and the tests share one definition.

import { formatInTimeZone, fromZonedTime } from "date-fns-tz";
import { daysUntilExpiry, licenceType, EXPIRING_DAYS } from "@/lib/licences";

// ---------------------------------------------------------------------------
// Portal sections
// ---------------------------------------------------------------------------

/** Owner setting: JSON list of the portal sections clients see. Missing = every section. */
export const SECTIONS_KEY = "client_portal_sections";
/** Per-client override of SECTIONS_KEY (same JSON list), set on the client's Portal access dialog. */
export const clientSectionsKey = (clientId: string) => `client_portal_sections:${clientId}`;
/** Owner setting: show licence numbers on the client portal ("true"); off by default. */
export const SHOW_LICENCE_NUMBERS_KEY = "client_portal_show_licence_numbers";
/** Owner setting: days after the week ends before untouched shifts are approved for the client (0 = never). */
export const AUTO_APPROVE_KEY = "client_timesheet_auto_approve_days";
/** Owner setting: invoices only bill shifts the client approved ("true"); off by default. */
export const INVOICE_REQUIRES_APPROVAL_KEY = "invoice_requires_client_approval";

export const PORTAL_SECTIONS = [
  { key: "guards", label: "Guards on site", href: "/client/guards" },
  { key: "roster", label: "Roster", href: "/client/roster" },
  { key: "attendance", label: "Attendance", href: "/client/attendance" },
  { key: "timesheets", label: "Timesheets", href: "/client/timesheets" },
  { key: "licences", label: "Licences", href: "/client/licences" },
  { key: "incidents", label: "Incidents", href: "/client/incidents" },
  { key: "activity", label: "Activity log", href: "/client/activity" },
  { key: "visitors", label: "Visitors", href: "/client/visitors" },
  { key: "patrols", label: "Patrols and alarms", href: "/client/patrols" },
  { key: "invoices", label: "Invoices and quotes", href: "/client/invoices" },
  { key: "reports", label: "Service reports", href: "/client/reports" },
  { key: "requests", label: "Requests", href: "/client/requests" },
] as const;
export type PortalSection = (typeof PORTAL_SECTIONS)[number]["key"];
export const SECTION_KEYS: PortalSection[] = PORTAL_SECTIONS.map((s) => s.key);

/** Presets offered on Settings → Client portal. */
export const SECTION_PRESETS: { key: string; label: string; sections: PortalSection[] }[] = [
  { key: "all", label: "Everything", sections: SECTION_KEYS },
  { key: "guards-licences-timesheets", label: "Guards, licences and timesheets only", sections: ["guards", "licences", "timesheets"] },
];

/**
 * The sections a client sees: the client's own override if set, else the
 * company setting, else every section. Unknown keys are dropped; a value
 * that isn't a JSON list means "not set".
 */
export function parseSections(raw: string | null | undefined): PortalSection[] | null {
  if (raw == null || raw === "") return null;
  try {
    const v = JSON.parse(raw);
    if (!Array.isArray(v)) return null;
    const set = new Set(v.filter((x): x is string => typeof x === "string"));
    return SECTION_KEYS.filter((k) => set.has(k));
  } catch {
    return null;
  }
}

export function effectiveSections(companyRaw: string | null | undefined, clientRaw?: string | null): PortalSection[] {
  return parseSections(clientRaw) ?? parseSections(companyRaw) ?? [...SECTION_KEYS];
}

/** Validation for the settings endpoint: null when fine, else the message. */
export function validatePortalSetting(key: string, value: string): string | null {
  if (key === SECTIONS_KEY || key.startsWith(`${SECTIONS_KEY}:`)) {
    if (key !== SECTIONS_KEY && value === "") return null; // clears a client override
    const parsed = parseSections(value);
    if (!parsed) return "Portal sections must be a list of sections.";
    try {
      if ((JSON.parse(value) as unknown[]).length !== parsed.length) return "Unknown portal section.";
    } catch { /* parsed above */ }
    return null;
  }
  if (key === SHOW_LICENCE_NUMBERS_KEY || key === INVOICE_REQUIRES_APPROVAL_KEY) return value === "true" || value === "false" ? null : "This setting must be on or off.";
  if (key === AUTO_APPROVE_KEY) return /^\d{1,2}$/.test(value) && Number(value) <= 60 ? null : "Auto-approve after 0 to 60 days (0 turns it off).";
  return null;
}

/** Which section a portal page belongs to; null for pages every client sees (overview, security). */
export function sectionForPath(path: string | null | undefined): PortalSection | null {
  if (!path) return null;
  const hit = PORTAL_SECTIONS.find((s) => path === s.href || path.startsWith(`${s.href}/`));
  return hit ? hit.key : null;
}

/**
 * Guard labels for one page: the name when the company shows names, else
 * "Guard 1", "Guard 2"… numbered in the order they first appear, so a
 * client can tell guards apart without learning who they are.
 */
export function guardLabeller(showNames: boolean) {
  const seen = new Map<string, string>();
  return (guardId: string | null, g: { firstName: string; lastName: string } | null | undefined): string | null => {
    if (!guardId || !g) return null;
    if (showNames) return `${g.firstName} ${g.lastName}`;
    let label = seen.get(guardId);
    if (!label) { label = `Guard ${seen.size + 1}`; seen.set(guardId, label); }
    return label;
  };
}

// ---------------------------------------------------------------------------
// Licences as a client sees them
// ---------------------------------------------------------------------------

/** Credentials a client may see. Driver's licences and police checks are personal records. */
export const CLIENT_HIDDEN_LICENCE_TYPES = new Set(["DRIVERS", "POLICE_CHECK"]);

export type ClientLicenceStatus = "VALID" | "EXPIRING" | "EXPIRED";

/** Valid, expiring (within 60 days) or expired, from the expiry date alone. */
export function clientLicenceStatus(expiry: Date | string | null, now = new Date()): ClientLicenceStatus {
  const d = daysUntilExpiry(expiry, now);
  if (d === null) return "VALID";
  if (d < 0) return "EXPIRED";
  return d <= EXPIRING_DAYS ? "EXPIRING" : "VALID";
}

export interface LicenceRow {
  id: string; guardId: string; type: string; number: string; state: string; expiryDate: Date | null;
  verification: string; verifyMethod: string | null; verifiedAt: Date | null;
}

export interface ClientLicence {
  id: string; guard: string; type: string; typeLabel: string; security: boolean; state: string; expiryDate: string | null;
  status: ClientLicenceStatus; verified: boolean; verifiedBy: "REGISTER" | "MANUAL" | null; verifiedAt: string | null;
  number: string | null;
}

/**
 * One licence as the client sees it. Never the document, the verifier's
 * name or the verification note; the number only when the company shows it.
 * Rejected credentials and personal records (driver's licence, police
 * check) aren't shown at all (null).
 */
export function clientLicence(l: LicenceRow, guard: string, opts: { showNumbers: boolean; now?: Date }): ClientLicence | null {
  if (l.verification === "REJECTED" || CLIENT_HIDDEN_LICENCE_TYPES.has(l.type)) return null;
  const t = licenceType(l.type);
  const verified = l.verification === "VERIFIED";
  return {
    id: l.id,
    guard,
    type: t.short,
    typeLabel: t.label,
    security: t.security,
    state: l.state,
    expiryDate: l.expiryDate ? l.expiryDate.toISOString().slice(0, 10) : null,
    status: clientLicenceStatus(l.expiryDate, opts.now),
    verified,
    verifiedBy: verified ? (l.verifyMethod === "REGISTER" || l.verifyMethod === "API" ? "REGISTER" : "MANUAL") : null,
    verifiedAt: verified && l.verifiedAt ? l.verifiedAt.toISOString() : null,
    number: opts.showNumbers ? l.number : null,
  };
}

export type GuardLicenceBadge = "VERIFIED" | "EXPIRING" | "EXPIRED" | "UNVERIFIED" | "NONE";

/** The one badge shown next to a guard on duty: their best security licence. */
export function guardLicenceBadge(licences: Pick<LicenceRow, "type" | "expiryDate" | "verification">[], now = new Date()): GuardLicenceBadge {
  const sec = licences.filter((l) => licenceType(l.type).security && l.verification !== "REJECTED");
  if (!sec.length) return "NONE";
  const current = sec.filter((l) => clientLicenceStatus(l.expiryDate, now) !== "EXPIRED");
  if (!current.length) return "EXPIRED";
  const verified = current.filter((l) => l.verification === "VERIFIED");
  if (!verified.length) return "UNVERIFIED";
  return verified.some((l) => clientLicenceStatus(l.expiryDate, now) === "VALID") ? "VERIFIED" : "EXPIRING";
}

// ---------------------------------------------------------------------------
// Client approval of timesheets
// ---------------------------------------------------------------------------

export type ClientApprovalStatus = "PENDING" | "APPROVED" | "APPROVED_AUTO" | "QUERIED";
export const APPROVED_STATES: ClientApprovalStatus[] = ["APPROVED", "APPROVED_AUTO"];

export interface ApprovalShift {
  guardId: string | null; status: string; endAt: Date; clockInAt: Date | null; clockOutAt: Date | null; tsStatus: string;
  workedStart: Date | null; workedEnd: Date | null; breakMins: number;
}
export interface ApprovalRow {
  status: string; approvedStart: Date | null; approvedEnd: Date | null; approvedBreakMins: number | null;
}

const same = (a: Date | null | undefined, b: Date | null | undefined) => (a?.getTime() ?? null) === (b?.getTime() ?? null);

/** True when the shift's worked times are no longer what the client approved. */
export function approvalStale(a: ApprovalRow, s: Pick<ApprovalShift, "workedStart" | "workedEnd" | "breakMins">): boolean {
  return !same(a.approvedStart, s.workedStart) || !same(a.approvedEnd, s.workedEnd) || (a.approvedBreakMins ?? null) !== s.breakMins;
}

/**
 * The client's status for a shift. No row is PENDING; an approval whose
 * worked times have since changed is PENDING again (the scheduled task also
 * writes that back, with an audit entry).
 */
export function effectiveApproval(a: ApprovalRow | null | undefined, s: Pick<ApprovalShift, "workedStart" | "workedEnd" | "breakMins">): ClientApprovalStatus {
  if (!a) return "PENDING";
  const st = a.status as ClientApprovalStatus;
  if (APPROVED_STATES.includes(st) && approvalStale(a, s)) return "PENDING";
  return (["PENDING", "APPROVED", "APPROVED_AUTO", "QUERIED"] as const).includes(st) ? st : "PENDING";
}

/** A shift a client can approve or query: a guard worked it and it's over (clocked out or marked worked). */
export function approvable(s: ApprovalShift, now = new Date()): boolean {
  if (!s.guardId || ["CANCELLED", "REJECTED", "NO_SHOW"].includes(s.status)) return false;
  if (s.clockInAt && !s.clockOutAt && s.tsStatus !== "APPROVED") return false; // still on duty
  const done = Boolean(s.clockOutAt) || s.status === "WORKED" || s.tsStatus === "APPROVED";
  return done && s.endAt.getTime() <= now.getTime();
}

export type ApprovalAction = "approve" | "query" | "decide" | "withdraw" | "reset" | "auto";

/**
 * The approval state machine. Returns the next status, or an error message
 * when the move isn't allowed.
 *   PENDING  --approve--> APPROVED      PENDING --auto--> APPROVED_AUTO
 *   PENDING|APPROVED* --query--> QUERIED
 *   QUERIED --decide/withdraw--> PENDING
 *   APPROVED* --reset (worked times changed)--> PENDING
 */
export function nextApproval(current: ClientApprovalStatus, action: ApprovalAction): { status: ClientApprovalStatus } | { error: string } {
  switch (action) {
    case "approve":
      if (current === "QUERIED") return { error: "You've asked for this shift's hours to be adjusted. Withdraw that request first, or wait for our answer." };
      if (APPROVED_STATES.includes(current)) return { error: "This shift is already approved." };
      return { status: "APPROVED" };
    case "auto":
      return current === "PENDING" ? { status: "APPROVED_AUTO" } : { error: "Only shifts waiting on the client are approved automatically." };
    case "query":
      if (current === "QUERIED") return { error: "There's already an open request to adjust this shift." };
      return { status: "QUERIED" };
    case "decide":
    case "withdraw":
      return current === "QUERIED" ? { status: "PENDING" } : { error: "There's no open request on this shift." };
    case "reset":
      return { status: "PENDING" };
  }
}

// ---------------------------------------------------------------------------
// Weeks and auto-approval, in the company's timezone
// ---------------------------------------------------------------------------

const addKey = (day: string, n: number) => new Date(Date.parse(`${day}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/** The Monday ("yyyy-MM-dd") of the local week containing `day`. */
export function mondayOf(day: string): string {
  const dow = new Date(`${day}T12:00:00Z`).getUTCDay(); // 0 = Sunday
  return addKey(day, -((dow + 6) % 7));
}

/** Monday of the local week a moment falls in. */
export const weekStartOf = (at: Date, tz: string) => mondayOf(formatInTimeZone(at, tz, "yyyy-MM-dd"));

/** Monday..Sunday bounds (UTC instants of local midnights) of the week starting `monday`. */
export function weekBounds(monday: string, tz: string): { from: Date; to: Date; sunday: string } {
  return { from: fromZonedTime(`${monday}T00:00:00`, tz), to: fromZonedTime(`${addKey(monday, 7)}T00:00:00`, tz), sunday: addKey(monday, 6) };
}

/** Last week's Monday: the portal's default period. */
export const lastWeekMonday = (tz: string, now = new Date()) => addKey(weekStartOf(now, tz), -7);

/**
 * When a shift that started at `startAt` is approved automatically: local
 * midnight `days` days after its week (Monday to Sunday) ends. Null when
 * auto-approval is off.
 */
export function autoApproveAt(startAt: Date, tz: string, days: number): Date | null {
  if (!(days > 0)) return null;
  return fromZonedTime(`${addKey(weekStartOf(startAt, tz), 7 + days)}T00:00:00`, tz);
}

/**
 * Shifts starting before this instant are due for auto-approval now: every
 * week whose end plus `days` has passed in the company's timezone.
 */
export function autoApproveCutoff(tz: string, days: number, now = new Date()): Date | null {
  if (!(days > 0)) return null;
  const today = formatInTimeZone(now, tz, "yyyy-MM-dd");
  // A week starting M is due when today >= M + 7 + days, so the latest due week starts at mondayOf(today - 7 - days).
  return fromZonedTime(`${addKey(mondayOf(addKey(today, -7 - days)), 7)}T00:00:00`, tz);
}

export const APPROVAL_LABEL: Record<ClientApprovalStatus, string> = {
  PENDING: "Waiting for approval",
  APPROVED: "Approved",
  APPROVED_AUTO: "Approved automatically",
  QUERIED: "Adjustment requested",
};

export const QUERY_STATUSES = ["OPEN", "ACCEPTED", "DECLINED", "WITHDRAWN"] as const;
export type QueryStatus = (typeof QUERY_STATUSES)[number];

/**
 * Whether an accepted query can change the timesheet: not once the shift is
 * invoiced (the client was billed for it) and not once it's in a pay run
 * (the employee was paid), though then it can still be accepted for billing.
 */
export function acceptanceMode(s: { payRunId: string | null; invoiceId: string | null }): "TIMESHEET" | "BILLING_ONLY" | "LOCKED" {
  if (s.invoiceId) return "LOCKED";
  if (s.payRunId) return "BILLING_ONLY";
  return "TIMESHEET";
}

/**
 * The times a client's accepted query sets: each proposed value, or what the
 * timesheet already says.
 */
export function proposedTimes(
  q: { proposedStart: Date | null; proposedEnd: Date | null; proposedBreakMins: number | null },
  cur: { start: Date; end: Date; breakMins: number },
): { start: Date; end: Date; breakMins: number } {
  return { start: q.proposedStart ?? cur.start, end: q.proposedEnd ?? cur.end, breakMins: q.proposedBreakMins ?? cur.breakMins };
}

/**
 * Invoicing filter: with client approval required, a shift is billable only
 * when the client approved its current times. An open query always holds it.
 */
export function billableForClient(
  s: { workedStart: Date | null; workedEnd: Date | null; breakMins: number; openQueries: number; approval: ApprovalRow | null },
  requireApproval: boolean,
): "OK" | "QUERIED" | "AWAITING_CLIENT" {
  if (s.openQueries > 0) return "QUERIED";
  if (!requireApproval) return "OK";
  return APPROVED_STATES.includes(effectiveApproval(s.approval, s)) ? "OK" : "AWAITING_CLIENT";
}
