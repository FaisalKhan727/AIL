// Occurrence book, visitor register and key/asset register: the pure half.

export const OCCURRENCE_CATEGORIES = ["PATROL", "OBSERVATION", "DELIVERY", "CONTRACTOR", "MAINTENANCE", "HANDOVER", "OTHER"] as const;
export type OccurrenceCategory = (typeof OCCURRENCE_CATEGORIES)[number];
export const OCCURRENCE_LABEL: Record<OccurrenceCategory, string> = {
  PATROL: "Patrol note",
  OBSERVATION: "Observation",
  DELIVERY: "Delivery",
  CONTRACTOR: "Contractor",
  MAINTENANCE: "Maintenance or hazard",
  HANDOVER: "Handover note",
  OTHER: "Other",
};

/** Company settings for what the client portal shows. */
export const PORTAL_DAR_KEY = "client_portal_show_dar"; // on unless "false"
export const PORTAL_VISITORS_KEY = "client_portal_show_visitors"; // off unless "true"
/** Service reports include the occurrence book unless "false". */
export const REPORT_DAR_KEY = "service_report_include_dar";

/** How far back the next guard at a site sees handover notes. */
export const HANDOVER_WINDOW_MS = 24 * 3_600_000;

export interface HandoverEntry { id: string; guardId: string | null; occurredAt: Date; category: string }

/**
 * Handover notes for a guard starting at a site: HANDOVER entries from the
 * last 24 hours written by someone else, newest first.
 */
export function handoverFor<T extends HandoverEntry>(entries: T[], guardId: string, now: Date): T[] {
  return entries
    .filter((e) => e.category === "HANDOVER" && e.guardId !== guardId && now.getTime() - e.occurredAt.getTime() <= HANDOVER_WINDOW_MS && e.occurredAt <= now)
    .sort((a, b) => b.occurredAt.getTime() - a.occurredAt.getTime());
}

/** Entry time from the phone: never in the future, at most 7 days back. */
export function clampEntryTime(at: Date | null, now: Date): Date {
  if (!at || Number.isNaN(at.getTime()) || at > now) return now;
  const floor = new Date(now.getTime() - 7 * 86_400_000);
  return at < floor ? floor : at;
}

// ---------------------------------------------------------------------------
// Visitors
// ---------------------------------------------------------------------------

export interface VisitorRow { id: string; siteId: string; name: string; company: string | null; host: string | null; badgeNo: string | null; signedInAt: Date; signedOutAt: Date | null }

/** Visitors on site now (signed in, not out), longest-present first. */
export function onSite<T extends VisitorRow>(rows: T[], now: Date = new Date()): T[] {
  return rows.filter((r) => !r.signedOutAt && r.signedInAt <= now).sort((a, b) => a.signedInAt.getTime() - b.signedInAt.getTime());
}

/** Roll-call: who is on site, grouped by location, with a count. */
export function rollCall<T extends VisitorRow>(rows: T[], siteName: (id: string) => string, now: Date = new Date()) {
  const present = onSite(rows, now);
  const by = new Map<string, T[]>();
  for (const r of present) by.set(r.siteId, [...(by.get(r.siteId) ?? []), r]);
  return {
    total: present.length,
    sites: [...by.entries()].map(([siteId, people]) => ({ siteId, siteName: siteName(siteId), count: people.length, people })).sort((a, b) => a.siteName.localeCompare(b.siteName)),
  };
}

/** Sign-out time: now, unless given and sensible (after sign-in, not in the future). */
export function signOutTime(signedInAt: Date, at: Date | null, now: Date): Date {
  if (!at || Number.isNaN(at.getTime()) || at > now) return now;
  return at < signedInAt ? signedInAt : at;
}

// ---------------------------------------------------------------------------
// Keys, cards, radios and other assets
// ---------------------------------------------------------------------------

export const ASSET_KINDS = ["KEY", "CARD", "RADIO", "EQUIPMENT", "OTHER"] as const;
export type AssetKind = (typeof ASSET_KINDS)[number];
export const ASSET_LABEL: Record<AssetKind, string> = { KEY: "Key", CARD: "Access card", RADIO: "Radio", EQUIPMENT: "Equipment", OTHER: "Other" };

export interface LoanRow { issuedAt: Date; dueBackAt: Date | null; returnedAt: Date | null }

/** Default: an item should be back within 12 hours (a shift) unless a return time was set. */
export const DEFAULT_LOAN_HOURS = 12;

export function loanDueAt(l: Pick<LoanRow, "issuedAt" | "dueBackAt">): Date {
  return l.dueBackAt ?? new Date(l.issuedAt.getTime() + DEFAULT_LOAN_HOURS * 3_600_000);
}

/** Out and past its return time. */
export function loanOverdue(l: LoanRow, now: Date = new Date()): boolean {
  return !l.returnedAt && loanDueAt(l).getTime() < now.getTime();
}

export function loanState(l: LoanRow, now: Date = new Date()): "RETURNED" | "OVERDUE" | "OUT" {
  if (l.returnedAt) return "RETURNED";
  return loanOverdue(l, now) ? "OVERDUE" : "OUT";
}
