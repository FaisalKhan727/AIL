// Patrol runs, routes, schedules and jobs on the server. A run covers one or
// more sites; its route is an ordered list of checkpoints (lib/patrol/*).
// Jobs fix their checkpoint order when created (randomised routes shuffle
// per job), so editing a route never changes a job already under way.
import { z } from "zod";
import { formatInTimeZone } from "date-fns-tz";
import { prisma } from "@/lib/prisma";
import { zBool, zNum, zOptId, zStr } from "@/lib/server/crud";
import { companyTz } from "@/lib/server/inspections";
import { addDaysIso, isHm, jobRouteOrder, tourWindows, type RunSchedule } from "@/lib/patrol/schedule";

export const runInclude = {
  client: { select: { id: true, name: true } },
  vehicle: { select: { id: true, code: true, rego: true } },
  sites: { orderBy: { position: "asc" as const }, include: { site: { select: { id: true, name: true, address: true, clientId: true } } } },
  routeItems: {
    orderBy: { position: "asc" as const },
    include: { checkpoint: { select: { id: true, name: true, method: true, siteId: true, zoneId: true, active: true, nfcUid: true, latitude: true, longitude: true, zone: { select: { name: true } }, site: { select: { name: true } } } } },
  },
  stops: { orderBy: { position: "asc" as const } },
  _count: { select: { jobs: true } },
};

const zHm = z.string().nullish().transform((v) => v || null).refine((v) => v === null || isHm(v), "Times must be HH:mm");

export const runSchema = z.object({
  code: zStr(12),
  name: zStr(120),
  clientId: zOptId,
  vehicleId: zOptId,
  rate: zNum.min(0),
  active: zBool,
  enforceOrder: z.boolean().optional(),
  randomise: z.boolean().optional(),
  toursPerDay: z.coerce.number().int().min(0).max(24).optional(),
  windowStart: zHm.optional(),
  windowEnd: zHm.optional(),
  days: z.array(z.number().int().min(0).max(6)).max(7).optional(),
  defaultGuardId: zOptId,
  siteIds: z.array(z.string().min(1)).max(50).optional(),
  route: z.array(z.object({ checkpointId: z.string().min(1), minDwellMins: z.coerce.number().int().min(0).max(240).nullish() })).max(200).optional(),
});
export type RunInput = z.infer<typeof runSchema>;

/** Every id in the payload belongs to this company (and checkpoints to the chosen sites). */
export async function refsOk(companyId: string, d: Partial<RunInput>): Promise<string | null> {
  const [c, v, g] = await Promise.all([
    d.clientId ? prisma.client.findFirst({ where: { id: d.clientId, companyId } }) : true,
    d.vehicleId ? prisma.vehicle.findFirst({ where: { id: d.vehicleId, companyId } }) : true,
    d.defaultGuardId ? prisma.guard.findFirst({ where: { id: d.defaultGuardId, companyId, active: true } }) : true,
  ]);
  if (!c || !v) return "client or vehicle not found";
  if (!g) return "guard not found";
  if (d.siteIds?.length) {
    const n = await prisma.site.count({ where: { id: { in: d.siteIds }, companyId } });
    if (n !== new Set(d.siteIds).size) return "site not found";
  }
  if (d.route?.length) {
    const ids = d.route.map((r) => r.checkpointId);
    if (new Set(ids).size !== ids.length) return "A checkpoint is on the route twice.";
    const cps = await prisma.checkpoint.findMany({ where: { id: { in: ids }, companyId }, select: { id: true, siteId: true } });
    if (cps.length !== ids.length) return "checkpoint not found";
    if (d.siteIds && cps.some((cp) => cp.siteId && !d.siteIds!.includes(cp.siteId))) return "A checkpoint on the route is at a site this patrol doesn't cover.";
  }
  return null;
}

/** Write a run's sites and route (replacing what was there). Inside a transaction. */
export async function writeRunLinks(tx: Pick<typeof prisma, "patrolRunSite" | "patrolRouteItem">, runId: string, d: Partial<RunInput>) {
  if (d.siteIds) {
    await tx.patrolRunSite.deleteMany({ where: { runId } });
    if (d.siteIds.length) await tx.patrolRunSite.createMany({ data: d.siteIds.map((siteId, position) => ({ runId, siteId, position })) });
  }
  if (d.route) {
    await tx.patrolRouteItem.deleteMany({ where: { runId } });
    if (d.route.length) await tx.patrolRouteItem.createMany({ data: d.route.map((r, position) => ({ runId, checkpointId: r.checkpointId, position, minDwellMins: r.minDwellMins ?? null })) });
  }
}

/** Run columns from the payload (without the links). */
export function runColumns<T extends Partial<RunInput>>(d: T): Omit<T, "siteIds" | "route"> {
  const { siteIds: _s, route: _r, ...cols } = d;
  return cols;
}

export const scheduleOf = (r: { toursPerDay: number; windowStart: string | null; windowEnd: string | null; days: number[] }): RunSchedule => ({
  toursPerDay: r.toursPerDay, windowStart: r.windowStart, windowEnd: r.windowEnd, days: r.days,
});

/** A run's route checkpoint ids, in route order (legacy runs: their stops, which kept their ids as checkpoints). */
export async function runRoute(runId: string): Promise<string[]> {
  const items = await prisma.patrolRouteItem.findMany({ where: { runId, checkpoint: { active: true } }, orderBy: { position: "asc" }, select: { checkpointId: true } });
  return items.map((i) => i.checkpointId);
}

/** The window for a one-off job on a date: the run's whole window, when it has one. */
export function manualWindow(run: { windowStart: string | null; windowEnd: string | null }, date: string, tz: string) {
  if (!run.windowStart && !run.windowEnd) return null;
  const [w] = tourWindows({ toursPerDay: 1, windowStart: run.windowStart, windowEnd: run.windowEnd, days: [0, 1, 2, 3, 4, 5, 6] }, date, tz);
  return w ?? null;
}

/**
 * Create the scheduled jobs a company's runs are due over the next `days`
 * days (from today, company time). Idempotent: a run's tour on a date is
 * created once; jobs removed by the office for a date already passed aren't
 * brought back because only today onwards is generated.
 */
export async function generateScheduledJobs(companyId: string, opts: { days?: number; now?: Date; runId?: string } = {}) {
  const now = opts.now ?? new Date();
  const tz = await companyTz(companyId);
  const today = formatInTimeZone(now, tz, "yyyy-MM-dd");
  const runs = await prisma.patrolRun.findMany({ where: { companyId, active: true, toursPerDay: { gt: 0 }, ...(opts.runId ? { id: opts.runId } : {}) } });
  let created = 0;
  for (const run of runs) {
    const route = await runRoute(run.id);
    if (!route.length) continue;
    const dates = Array.from({ length: opts.days ?? 7 }, (_, i) => addDaysIso(today, i));
    const existing = await prisma.patrolJob.findMany({ where: { runId: run.id, date: { in: dates.map((d) => new Date(`${d}T00:00:00.000Z`)) } }, select: { date: true, tour: true } });
    const have = new Set(existing.map((j) => `${j.date.toISOString().slice(0, 10)}:${j.tour}`));
    for (const date of dates) {
      for (const w of tourWindows(scheduleOf(run), date, tz)) {
        if (have.has(`${date}:${w.tour}`) || w.end.getTime() < now.getTime()) continue;
        const routeOrder = jobRouteOrder(route, run.randomise, { runId: run.id, date, tour: w.tour });
        await prisma.patrolJob.create({
          data: {
            companyId, runId: run.id, date: new Date(`${date}T00:00:00.000Z`), tour: w.tour, guardId: run.defaultGuardId,
            stopCount: routeOrder.length, rate: run.rate, routeOrder, enforceOrder: run.enforceOrder, windowStart: w.start, windowEnd: w.end,
          },
        }).then(() => created++).catch(() => { /* created by a concurrent run */ });
      }
    }
  }
  return created;
}

export const jobInclude = {
  run: {
    include: {
      client: { select: { name: true } },
      vehicle: { select: { code: true, rego: true } },
      stops: { orderBy: { position: "asc" as const } },
    },
  },
  scans: { orderBy: { at: "asc" as const }, include: { photo: { select: { id: true, size: true } } } },
  alerts: { orderBy: { createdAt: "asc" as const } },
};

export interface RouteStop {
  id: string;
  name: string;
  address: string | null;
  instructions: string | null;
  method: string;
  siteId: string | null;
  siteName: string | null;
  zoneId: string | null;
  zoneName: string | null;
  latitude: number | null;
  longitude: number | null;
  radiusM: number | null;
  requirePhoto: boolean;
  requireNote: boolean;
}

/**
 * A job's checkpoints in the job's order. Jobs created before checkpoints
 * existed (or by scripts) fall back to the run's route, then its stops.
 */
export async function jobStops(job: { runId: string; routeOrder: string[] }, legacyStops: { id: string; name: string; address: string | null; instructions: string | null }[] = []): Promise<RouteStop[]> {
  const order = job.routeOrder.length ? job.routeOrder : await runRoute(job.runId);
  const ids = order.length ? order : legacyStops.map((s) => s.id);
  const cps = await prisma.checkpoint.findMany({
    where: { id: { in: ids } },
    include: { site: { select: { name: true, latitude: true, longitude: true, geofenceM: true } }, zone: { select: { name: true, latitude: true, longitude: true, radiusM: true } } },
  });
  const byId = new Map(cps.map((c) => [c.id, c]));
  const legacy = new Map(legacyStops.map((s) => [s.id, s]));
  return ids.flatMap((id): RouteStop[] => {
    const c = byId.get(id);
    if (c) {
      const pos = checkpointPosition(c);
      return [{
        id: c.id, name: c.name, address: c.address, instructions: c.instructions, method: c.method,
        siteId: c.siteId, siteName: c.site?.name ?? null, zoneId: c.zoneId, zoneName: c.zone?.name ?? null,
        latitude: pos?.lat ?? null, longitude: pos?.lng ?? null, radiusM: pos?.radiusM ?? null,
        requirePhoto: c.requirePhoto, requireNote: c.requireNote,
      }];
    }
    const s = legacy.get(id);
    return s ? [{ id: s.id, name: s.name, address: s.address, instructions: s.instructions, method: "MANUAL", siteId: null, siteName: null, zoneId: null, zoneName: null, latitude: null, longitude: null, radiusM: null, requirePhoto: false, requireNote: false }] : [];
  });
}

type Located = { latitude: number | null; longitude: number | null; radiusM: number | null };
/** Where a checkpoint is: its own point, else its zone's, else its site's (with the site's geofence). */
export function checkpointPosition(c: Located & { zone?: Located | null; site?: { latitude: number | null; longitude: number | null; geofenceM: number } | null }): { lat: number; lng: number; radiusM: number | null } | null {
  if (c.latitude != null && c.longitude != null) return { lat: c.latitude, lng: c.longitude, radiusM: c.radiusM ?? c.zone?.radiusM ?? null };
  if (c.zone?.latitude != null && c.zone.longitude != null) return { lat: c.zone.latitude, lng: c.zone.longitude, radiusM: c.radiusM ?? c.zone.radiusM ?? null };
  if (c.site?.latitude != null && c.site.longitude != null) return { lat: c.site.latitude, lng: c.site.longitude, radiusM: c.radiusM ?? c.site.geofenceM };
  return null;
}

/** "••••" for lists: gate codes are only shown when editing or to the guard on an active job. */
export function maskNotes(v: string | null | undefined): string | null {
  return v ? "••••••" : null;
}
