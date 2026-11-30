// Recording checkpoint scans (staff app, native apps, offline replay),
// closing jobs, and the alerts managers get about patrols. Every lookup is
// scoped to the caller's company; the rules themselves are in
// lib/patrol/rules.ts.
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { closedJobStatus } from "@/lib/ops";
import { enqueueMany } from "@/lib/jobs";
import { sniffMime } from "@/lib/messaging/attachments";
import { evaluateScan, pendingCheckpoints, scanTime, type PriorScan, type ScanError, type ScanFlag, type ScanMethod } from "@/lib/patrol/rules";
import { normaliseNfcUid } from "@/lib/patrol/tokens";
import { alertPhones } from "@/lib/server/inspections";
import { checkpointPosition, runRoute } from "@/lib/server/patrol";

export const PHOTO_MAX_BYTES = 2_000_000;
const PHOTO_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);

/** A photo sent as a data: URL; the type comes from the bytes, never the claim. */
export function decodeScanPhoto(dataUrl: string): { mime: string; data: Buffer } | null {
  const m = /^data:[\w/+.-]*;base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl);
  if (!m) return null;
  const data = Buffer.from(m[1], "base64");
  if (!data.length || data.length > PHOTO_MAX_BYTES) return null;
  const mime = sniffMime(data);
  return mime && PHOTO_TYPES.has(mime) ? { mime, data } : null;
}

export interface ScanInput {
  companyId: string;
  guardId: string;
  /** The job being worked; left out when a QR label or tag is scanned from outside a job. */
  jobId?: string | null;
  method: ScanMethod;
  checkpointId?: string | null;
  qrToken?: string | null;
  nfcUid?: string | null;
  lat?: number | null;
  lng?: number | null;
  accuracyM?: number | null;
  note?: string | null;
  photo?: string | null;
  opId?: string | null;
  /** Phone time of an offline scan. */
  at?: Date | null;
  offline?: boolean;
}

export interface ScanCheckpointRef { id: string; name: string; requirePhoto: boolean; requireNote: boolean; method: string }

export type ScanResult =
  | { ok: true; duplicate: boolean; jobId: string; scanId: string | null; checkpoint: ScanCheckpointRef; flags: ScanFlag[]; at: Date }
  | { ok: false; status: number; code: ScanError | "bad_photo" | "needs_token"; message: string; checkpoint?: ScanCheckpointRef; jobId?: string };

const cpSelect = {
  id: true, companyId: true, siteId: true, name: true, method: true, active: true, latitude: true, longitude: true, radiusM: true, requirePhoto: true, requireNote: true,
  zone: { select: { name: true, latitude: true, longitude: true, radiusM: true } },
  site: { select: { name: true, latitude: true, longitude: true, geofenceM: true } },
} satisfies Prisma.CheckpointSelect;

const ref = (c: { id: string; name: string; requirePhoto: boolean; requireNote: boolean; method: string }): ScanCheckpointRef => ({ id: c.id, name: c.name, requirePhoto: c.requirePhoto, requireNote: c.requireNote, method: c.method });
const notFound = { ok: false as const, status: 404, code: "not_found" as const, message: "That checkpoint isn't on any of your patrols." };

/** Record one scan. Never throws for a bad scan; returns why it was refused. */
export async function recordScan(input: ScanInput, now: Date = new Date()): Promise<ScanResult> {
  const { companyId, guardId } = input;

  // Which checkpoint: the token or tag is the proof for QR and NFC scans.
  let cp: Prisma.CheckpointGetPayload<{ select: typeof cpSelect }> | null = null;
  if (input.method === "QR") {
    if (!input.qrToken) return { ok: false, status: 400, code: "needs_token", message: "Scan the checkpoint's QR code." };
    cp = await prisma.checkpoint.findUnique({ where: { qrCode: input.qrToken }, select: cpSelect });
  } else if (input.method === "NFC") {
    const uid = normaliseNfcUid(input.nfcUid);
    if (!uid) return { ok: false, status: 400, code: "needs_token", message: "That tag couldn't be read. Hold the phone still against the tag and try again." };
    cp = await prisma.checkpoint.findUnique({ where: { companyId_nfcUid: { companyId, nfcUid: uid } }, select: cpSelect });
  } else if (input.checkpointId) {
    cp = await prisma.checkpoint.findFirst({ where: { id: input.checkpointId, companyId }, select: cpSelect });
  }
  if (!cp || cp.companyId !== companyId) return notFound;

  // Which job: the one given, else this guard's job under way with this checkpoint on it.
  let job = input.jobId
    ? await prisma.patrolJob.findFirst({ where: { id: input.jobId, companyId }, include: { run: { select: { vehicleId: true } } } })
    : await prisma.patrolJob.findFirst({ where: { companyId, guardId, status: "ACTIVE", routeOrder: { has: cp.id } }, orderBy: { startedAt: "desc" }, include: { run: { select: { vehicleId: true } } } });
  if (!job && !input.jobId) {
    const waiting = await prisma.patrolJob.findFirst({ where: { companyId, guardId, status: "SCHEDULED", routeOrder: { has: cp.id } }, orderBy: { date: "asc" }, include: { run: { select: { code: true, name: true } } } });
    if (waiting) return { ok: false, status: 409, code: "job_not_active", message: `Start patrol ${waiting.run.code} ${waiting.run.name} before scanning ${cp.name}.`, checkpoint: ref(cp), jobId: waiting.id };
    return { ok: false, status: 409, code: "not_on_route", message: `${cp.name} isn't on a patrol you have under way.`, checkpoint: ref(cp) };
  }
  if (!job) return notFound;
  // Jobs created before routes were fixed per job use the run's route.
  const routeOrder = job.routeOrder.length ? job.routeOrder : await runRoute(job.runId);

  // A replayed offline scan.
  if (input.opId) {
    const seen = await prisma.patrolScan.findUnique({ where: { jobId_opId: { jobId: job.id, opId: input.opId } } });
    if (seen) return { ok: true, duplicate: true, jobId: job.id, scanId: seen.id, checkpoint: ref(cp), flags: seen.flags as ScanFlag[], at: seen.at };
  }

  let photo: { mime: string; data: Buffer } | null = null;
  if (input.photo) {
    photo = decodeScanPhoto(input.photo);
    if (!photo) return { ok: false, status: 400, code: "bad_photo", message: "The photo couldn't be used. Take a JPEG, PNG or WebP photo under 2 MB.", checkpoint: ref(cp), jobId: job.id };
  }

  const scans = await prisma.patrolScan.findMany({ where: { jobId: job.id }, select: { id: true, stopId: true, status: true, at: true, lat: true, lng: true } });
  const [priorCps, items] = await Promise.all([
    prisma.checkpoint.findMany({ where: { id: { in: scans.map((s) => s.stopId) } }, select: cpSelect }),
    prisma.patrolRouteItem.findMany({ where: { runId: job.runId }, select: { checkpointId: true, minDwellMins: true } }),
  ]);
  const cpById = new Map(priorCps.map((c) => [c.id, c]));
  const dwell = new Map(items.map((i) => [i.checkpointId, i.minDwellMins]));
  const prior: PriorScan[] = scans.map((s) => {
    const c = cpById.get(s.stopId);
    const p = c ? checkpointPosition(c) : null;
    return { stopId: s.stopId, status: s.status, at: s.at, lat: s.lat, lng: s.lng, siteId: c?.siteId ?? null, position: p ? { lat: p.lat, lng: p.lng } : null, minDwellMins: dwell.get(s.stopId) ?? null };
  });
  const pos = checkpointPosition(cp);
  const at = input.offline ? scanTime(input.at, now, job.startedAt) : now;
  const verdict = evaluateScan(
    { companyId, guardId },
    { id: job.id, companyId: job.companyId, guardId: job.guardId, status: job.status, routeOrder, enforceOrder: job.enforceOrder, startedAt: job.startedAt, vehicle: Boolean(job.run.vehicleId) },
    { id: cp.id, companyId: cp.companyId, siteId: cp.siteId, name: cp.name, method: cp.method, active: cp.active, position: pos ? { lat: pos.lat, lng: pos.lng } : null, radiusM: pos?.radiusM ?? null, requirePhoto: cp.requirePhoto, requireNote: cp.requireNote },
    prior,
    { method: input.method, at, lat: input.lat, lng: input.lng, accuracyM: input.accuracyM, note: input.note, hasPhoto: Boolean(photo), offline: input.offline },
  );
  if (!verdict.ok) return { ok: false, status: verdict.status, code: verdict.code, message: verdict.message, checkpoint: ref(cp), jobId: job.id };
  if (verdict.duplicate) {
    const s = scans.find((x) => x.stopId === cp!.id);
    return { ok: true, duplicate: true, jobId: job.id, scanId: s?.id ?? null, checkpoint: ref(cp), flags: [], at: s?.at ?? at };
  }

  const fix = input.lat != null && input.lng != null && Number.isFinite(input.lat) && Number.isFinite(input.lng) ? { lat: input.lat, lng: input.lng, accuracyM: input.accuracyM ?? null } : {};
  const data = {
    status: "SCANNED", at, note: input.note?.trim() || null, method: input.method, flags: verdict.flags, opId: input.opId ?? null,
    siteName: cp.site?.name ?? null, zoneName: cp.zone?.name ?? null, guardId, stopName: cp.name, ...fix,
  };
  try {
    const scan = await prisma.$transaction(async (tx) => {
      const s = await tx.patrolScan.upsert({ where: { jobId_stopId: { jobId: job!.id, stopId: cp!.id } }, update: data, create: { ...data, jobId: job!.id, stopId: cp!.id } });
      if (photo) await tx.patrolScanPhoto.upsert({ where: { scanId: s.id }, update: { mime: photo.mime, size: photo.data.length, data: photo.data }, create: { scanId: s.id, mime: photo.mime, size: photo.data.length, data: photo.data } });
      return s;
    });
    return { ok: true, duplicate: false, jobId: job.id, scanId: scan.id, checkpoint: ref(cp), flags: verdict.flags, at };
  } catch (e) {
    // The same scan arriving twice at once: the other request recorded it.
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") return { ok: true, duplicate: true, jobId: job.id, scanId: null, checkpoint: ref(cp), flags: [], at };
    throw e;
  }
}

/**
 * Close a job: checkpoints with nothing recorded become misses (flagged
 * AUTO_MISSED), the status follows from what was scanned, and managers are
 * told about any misses.
 */
export async function closeJob(job: { id: string; companyId: string; runId: string; routeOrder: string[]; stopCount: number }, now: Date = new Date()) {
  const routeOrder = job.routeOrder.length ? job.routeOrder : await runRoute(job.runId);
  const scans = await prisma.patrolScan.findMany({ where: { jobId: job.id }, select: { stopId: true, status: true } });
  const pending = pendingCheckpoints(routeOrder, scans);
  const names = new Map((await prisma.checkpoint.findMany({ where: { id: { in: pending } }, select: { id: true, name: true, site: { select: { name: true } }, zone: { select: { name: true } } } })).map((c) => [c.id, c]));
  if (pending.length) {
    await prisma.patrolScan.createMany({
      data: pending.map((id) => ({ jobId: job.id, stopId: id, stopName: names.get(id)?.name ?? "Checkpoint", status: "MISSED", at: now, note: "Not scanned", flags: ["AUTO_MISSED"], siteName: names.get(id)?.site?.name ?? null, zoneName: names.get(id)?.zone?.name ?? null })),
      skipDuplicates: true,
    });
  }
  const scanned = scans.filter((s) => s.status === "SCANNED").length;
  const status = closedJobStatus(scanned, job.stopCount);
  await prisma.patrolJob.update({ where: { id: job.id }, data: { status, completedAt: now } });
  const missed = await prisma.patrolScan.findMany({ where: { jobId: job.id, status: "MISSED" }, select: { stopName: true } });
  if (missed.length) {
    const j = await prisma.patrolJob.findUnique({ where: { id: job.id }, include: { run: { select: { code: true, name: true } } } });
    const list = missed.slice(0, 5).map((m) => m.stopName).join(", ") + (missed.length > 5 ? ` and ${missed.length - 5} more` : "");
    await patrolAlert(job.companyId, job.id, "MISSED", `Patrol ${j?.run.code} ${j?.run.name} finished with ${missed.length} missed checkpoint${missed.length === 1 ? "" : "s"}: ${list}.`);
  }
  return { status, missed: missed.length, scanned };
}

/** Undo a close: the automatic misses go, the job is back under way (or waiting). */
export async function reopenJob(job: { id: string; startedAt: Date | null }) {
  await prisma.$transaction([
    prisma.patrolScan.deleteMany({ where: { jobId: job.id, flags: { has: "AUTO_MISSED" } } }),
    prisma.patrolJob.update({ where: { id: job.id }, data: { status: job.startedAt ? "ACTIVE" : "SCHEDULED", completedAt: null } }),
  ]);
}

/**
 * Text the company's attendance contacts about a patrol, once per job and
 * key (PatrolAlert is unique on both), through the job queue. Respects the
 * attendance alerts switch. Returns whether this call raised the alert.
 */
export async function patrolAlert(companyId: string, jobId: string, key: string, text: string): Promise<boolean> {
  const claimed = await prisma.patrolAlert.create({ data: { companyId, jobId, key } }).catch(() => null);
  if (!claimed) return false;
  const on = await prisma.setting.findUnique({ where: { companyId_key: { companyId, key: "attendance_alerts" } } });
  if (on?.value === "false") {
    await prisma.patrolAlert.update({ where: { id: claimed.id }, data: { sentTo: "alerts off" } });
    return true;
  }
  const phones = await alertPhones(companyId);
  const queued = await enqueueMany(phones.map((to) => ({ kind: "sms.send", companyId, payload: { to, body: `Vigilo: ${text}` }, dedupeKey: `patrol:${jobId}:${key}:${to}` })));
  await prisma.patrolAlert.update({ where: { id: claimed.id }, data: { sentTo: phones.length ? `${queued} of ${phones.length} contact${phones.length === 1 ? "" : "s"}` : "no contacts set" } });
  return true;
}

/**
 * Late and overdue tours: a scheduled job not started within the grace
 * after its window opened, and a job still under way after its window
 * closed. Alerts are raised once per job.
 */
export async function patrolTimingAlerts(now: Date = new Date(), graceMins = 15) {
  const grace = graceMins * 60_000;
  const since = new Date(now.getTime() - 24 * 3_600_000);
  const [late, overdue] = await Promise.all([
    prisma.patrolJob.findMany({
      where: { status: "SCHEDULED", windowStart: { gte: since, lte: new Date(now.getTime() - grace) }, alerts: { none: { key: "LATE_START" } } },
      include: { run: { select: { code: true, name: true } } }, take: 500,
    }),
    prisma.patrolJob.findMany({
      where: { status: "ACTIVE", windowEnd: { gte: since, lte: new Date(now.getTime() - grace) }, alerts: { none: { key: "OVERDUE" } } },
      include: { run: { select: { code: true, name: true } } }, take: 500,
    }),
  ]);
  const guards = new Map((await prisma.guard.findMany({ where: { id: { in: [...late, ...overdue].map((j) => j.guardId).filter((g): g is string => Boolean(g)) } }, select: { id: true, firstName: true, lastName: true } })).map((g) => [g.id, `${g.firstName} ${g.lastName}`]));
  let raised = 0;
  for (const j of late) {
    const who = j.guardId ? `${guards.get(j.guardId) ?? "The assigned guard"} hasn't started it` : "no guard is assigned";
    if (await patrolAlert(j.companyId, j.id, "LATE_START", `Patrol ${j.run.code} ${j.run.name} (tour ${j.tour}) is late: ${who}.`)) raised++;
  }
  for (const j of overdue) {
    if (await patrolAlert(j.companyId, j.id, "OVERDUE", `Patrol ${j.run.code} ${j.run.name} (tour ${j.tour}) is still under way after its window closed${j.guardId ? ` (${guards.get(j.guardId) ?? "guard"})` : ""}.`)) raised++;
  }
  return { late: late.length, overdue: overdue.length, raised };
}

/** A scan request body (lib/patrol/scan-schema.ts) as recordScan input. */
export function scanInput(auth: { companyId: string; guardId: string }, b: import("@/lib/patrol/scan-schema").ScanBody, opts: { jobId?: string | null; offline?: boolean } = {}): ScanInput {
  return {
    companyId: auth.companyId, guardId: auth.guardId, jobId: opts.jobId ?? b.jobId ?? null, method: b.method,
    checkpointId: b.checkpointId ?? null, qrToken: b.qrToken ?? null, nfcUid: b.nfcUid ?? null,
    lat: b.lat ?? null, lng: b.lng ?? null, accuracyM: b.accuracy ?? null, note: b.note ?? null, photo: b.photo ?? null,
    opId: b.opId ?? null, at: b.at ? new Date(b.at) : null, offline: opts.offline ?? Boolean(b.at),
  };
}
