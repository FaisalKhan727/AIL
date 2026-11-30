// Whether a checkpoint scan counts, and what is suspicious about it. Pure:
// the server loads the job, checkpoint and earlier scans and asks here, so
// the rules are unit-tested without a database.
import { checkLocation, haversineMetres, isValidFix } from "@/lib/attendance/geo";

export const SCAN_METHODS = ["NFC", "QR", "GPS", "MANUAL"] as const;
export type ScanMethod = (typeof SCAN_METHODS)[number];

export const SCAN_FLAGS = ["OUT_OF_ORDER", "TOO_FAST", "SHORT_DWELL", "MANUAL", "OFFLINE", "OFF_SITE", "AUTO_MISSED"] as const;
export type ScanFlag = (typeof SCAN_FLAGS)[number];

export const FLAG_LABELS: Record<ScanFlag, string> = {
  OUT_OF_ORDER: "Out of order",
  TOO_FAST: "Too fast",
  SHORT_DWELL: "Short stay",
  MANUAL: "Manual",
  OFFLINE: "Sent later",
  OFF_SITE: "Away from checkpoint",
  AUTO_MISSED: "Not scanned",
};

export const METHOD_LABELS: Record<ScanMethod, string> = { NFC: "NFC tag", QR: "QR code", GPS: "GPS", MANUAL: "Manual" };

/** Radius used for a GPS checkpoint without its own. */
export const DEFAULT_CHECKPOINT_RADIUS_M = 50;
/** Tagged scans further than this (plus radius and GPS accuracy) from the checkpoint are flagged. */
export const OFF_SITE_SLACK_M = 150;
/** Fastest believable travel between checkpoints: on foot and in a vehicle (m/s). */
export const MAX_FOOT_SPEED_MPS = 4; // ~14 km/h, a run
export const MAX_VEHICLE_SPEED_MPS = 35; // ~126 km/h
/** Below this distance travel speed isn't meaningful (GPS noise, same building). */
const MIN_TRAVEL_M = 100;
/** Checkpoints at different sites with no coordinates: faster than this is flagged. */
const MIN_SITE_HOP_MS = 60_000;
/** Offline scans may carry a phone time this far ahead of the server's. */
export const CLOCK_SKEW_MS = 2 * 60_000;
/** Offline scans older than this are refused (ask the office instead). */
export const OFFLINE_MAX_AGE_MS = 24 * 3_600_000;

export interface Point { lat: number; lng: number }

export interface ScanCaller { companyId: string; guardId: string }

export interface ScanJob {
  id: string;
  companyId: string;
  guardId: string | null;
  status: string;
  routeOrder: string[];
  enforceOrder: boolean;
  startedAt: Date | null;
  /** A vehicle patrol: faster travel between checkpoints is believable. */
  vehicle: boolean;
}

export interface ScanCheckpoint {
  id: string;
  companyId: string;
  siteId: string | null;
  name: string;
  method: string;
  active: boolean;
  /** Where the checkpoint is: its own coordinates, else its zone's, else its site's. */
  position: Point | null;
  radiusM: number | null;
  requirePhoto: boolean;
  requireNote: boolean;
}

export interface PriorScan {
  stopId: string;
  status: string; // SCANNED | MISSED
  at: Date;
  lat?: number | null;
  lng?: number | null;
  siteId?: string | null;
  position?: Point | null;
  minDwellMins?: number | null;
}

export interface ScanAttempt {
  method: ScanMethod;
  at: Date;
  lat?: number | null;
  lng?: number | null;
  accuracyM?: number | null;
  note?: string | null;
  hasPhoto?: boolean;
  offline?: boolean;
}

export type ScanError =
  | "not_found"
  | "not_assigned"
  | "job_not_active"
  | "not_on_route"
  | "inactive"
  | "needs_location"
  | "off_site"
  | "needs_reason"
  | "needs_photo"
  | "needs_note";

export type ScanVerdict =
  | { ok: true; duplicate: boolean; flags: ScanFlag[]; distanceM: number | null }
  | { ok: false; status: number; code: ScanError; message: string; distanceM?: number };

const fail = (status: number, code: ScanError, message: string, extra: { distanceM?: number } = {}): ScanVerdict => ({ ok: false, status, code, message, ...extra });

function fixOf(a: { lat?: number | null; lng?: number | null }): Point | null {
  return isValidFix(a.lat, a.lng) ? { lat: a.lat as number, lng: a.lng as number } : null;
}

function distanceLabel(m: number): string {
  return m < 1000 ? `${Math.round(m)} m` : `${(m / 1000).toFixed(1)} km`;
}

/**
 * Decide on one scan. Refusals come first (wrong company, not this guard's
 * job, job not under way, checkpoint not on the route, missing proof);
 * then a repeat of a checkpoint already scanned is a harmless duplicate;
 * otherwise the scan counts, with flags for the office to review.
 */
export function evaluateScan(caller: ScanCaller, job: ScanJob, cp: ScanCheckpoint, prior: PriorScan[], a: ScanAttempt): ScanVerdict {
  // Tenancy first, and the same answer whether the job or checkpoint is
  // missing or someone else's, so ids and tokens can't be probed.
  if (job.companyId !== caller.companyId || cp.companyId !== caller.companyId) return fail(404, "not_found", "That checkpoint isn't on any of your patrols.");
  if (job.guardId !== caller.guardId) return fail(403, "not_assigned", "This patrol isn't assigned to you.");
  if (job.status !== "ACTIVE") return fail(409, "job_not_active", job.status === "SCHEDULED" ? "Start the patrol before scanning checkpoints." : "This patrol has finished.");
  if (!job.routeOrder.includes(cp.id)) return fail(409, "not_on_route", `${cp.name} isn't on this patrol.`);

  const done = prior.find((p) => p.stopId === cp.id);
  if (done?.status === "SCANNED") return { ok: true, duplicate: true, flags: [], distanceM: null };
  if (!cp.active) return fail(409, "inactive", `${cp.name} has been switched off. Tell the office.`);

  const flags: ScanFlag[] = [];
  const fix = fixOf(a);
  let distanceM: number | null = null;
  const radius = cp.radiusM ?? DEFAULT_CHECKPOINT_RADIUS_M;
  if (fix && cp.position) distanceM = Math.round(haversineMetres(cp.position.lat, cp.position.lng, fix.lat, fix.lng));

  // Proof of presence.
  if (a.method === "GPS") {
    if (!cp.position) return fail(422, "needs_location", `${cp.name} has no location set, so it can't be checked by GPS. Scan its tag or check in manually.`);
    if (!fix) return fail(422, "needs_location", "Your location isn't available. Allow location for this app and try again.");
    const c = checkLocation({ siteLat: cp.position.lat, siteLng: cp.position.lng, radiusM: radius, lat: fix.lat, lng: fix.lng, accuracyM: a.accuracyM });
    if (!c.onSite) return fail(422, "off_site", `You're ${distanceLabel(c.distanceM)} from ${cp.name}. Move closer and try again.`, { distanceM: c.distanceM });
  } else if (a.method === "MANUAL") {
    // A checkpoint set up for manual check-in needs nothing more; overriding
    // a tag or GPS checkpoint needs a reason and is flagged.
    if (cp.method !== "MANUAL") {
      if (!a.note || a.note.trim().length < 3) return fail(422, "needs_reason", "Say why the checkpoint couldn't be scanned.");
      flags.push("MANUAL");
    }
  } else if (fix && cp.position) {
    // A tag or label scanned far from where it should be: a copied QR code, or a moved tag.
    const c = checkLocation({ siteLat: cp.position.lat, siteLng: cp.position.lng, radiusM: radius + OFF_SITE_SLACK_M, lat: fix.lat, lng: fix.lng, accuracyM: a.accuracyM });
    if (!c.onSite) flags.push("OFF_SITE");
  }

  if (cp.requirePhoto && !a.hasPhoto) return fail(422, "needs_photo", `${cp.name} needs a photo.`);
  if (cp.requireNote && !(a.note && a.note.trim())) return fail(422, "needs_note", `${cp.name} needs a note.`);

  if (a.offline) flags.push("OFFLINE");

  // Order: every checkpoint before this one on the route should have a record.
  if (job.enforceOrder) {
    const idx = job.routeOrder.indexOf(cp.id);
    const recorded = new Set(prior.map((p) => p.stopId));
    if (job.routeOrder.slice(0, idx).some((id) => !recorded.has(id))) flags.push("OUT_OF_ORDER");
  }

  // Travel since the previous scan.
  const last = prior.filter((p) => p.status === "SCANNED" && p.at.getTime() <= a.at.getTime()).sort((x, y) => y.at.getTime() - x.at.getTime())[0];
  if (last) {
    const dt = Math.max(1, a.at.getTime() - last.at.getTime());
    const from = fixOf(last) ?? last.position ?? null;
    const to = fix ?? cp.position;
    const maxSpeed = job.vehicle ? MAX_VEHICLE_SPEED_MPS : MAX_FOOT_SPEED_MPS;
    if (from && to) {
      const d = haversineMetres(from.lat, from.lng, to.lat, to.lng);
      if (d > MIN_TRAVEL_M && d / (dt / 1000) > maxSpeed) flags.push("TOO_FAST");
    } else if (last.siteId && cp.siteId && last.siteId !== cp.siteId && dt < MIN_SITE_HOP_MS) {
      flags.push("TOO_FAST");
    }
    if (last.minDwellMins && dt < last.minDwellMins * 60_000) flags.push("SHORT_DWELL");
  }

  return { ok: true, duplicate: false, flags, distanceM };
}

/**
 * The time an offline scan is recorded at: the phone's time when believable
 * (not in the future, not before the job started, not too old), else now.
 */
export function scanTime(deviceAt: Date | null | undefined, now: Date, startedAt: Date | null): Date {
  if (!deviceAt || Number.isNaN(deviceAt.getTime())) return now;
  const t = deviceAt.getTime();
  if (t > now.getTime() + CLOCK_SKEW_MS) return now;
  if (t < now.getTime() - OFFLINE_MAX_AGE_MS) return now;
  if (startedAt && t < startedAt.getTime()) return startedAt;
  return t > now.getTime() ? now : deviceAt;
}

/** Route checkpoints with no scan or miss recorded: these become misses when the job closes. */
export function pendingCheckpoints(routeOrder: string[], scans: { stopId: string }[]): string[] {
  const seen = new Set(scans.map((s) => s.stopId));
  return routeOrder.filter((id) => !seen.has(id));
}
