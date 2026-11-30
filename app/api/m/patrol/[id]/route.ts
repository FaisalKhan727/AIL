import { NextResponse } from "next/server";
import { moduleOff } from "@/lib/server/modules";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { jsonError, requireGuard } from "@/lib/api";
import { VEHICLE_CHECK_ITEMS } from "@/lib/ops";
import { scanBodySchema } from "@/lib/patrol/scan-schema";
import { jobStops, runRoute } from "@/lib/server/patrol";
import { closeJob, recordScan, scanInput } from "@/lib/server/patrol-scan";

async function load(id: string, guardId: string, companyId: string) {
  return prisma.patrolJob.findFirst({
    where: { id, guardId, companyId },
    include: { run: { include: { stops: { orderBy: { position: "asc" } }, vehicle: true } }, scans: true },
  });
}
type Job = NonNullable<Awaited<ReturnType<typeof load>>>;

/**
 * The job as the guard sees it: checkpoints in this job's order with their
 * site and sub-site, and the sub-sites' instructions. Access notes (gate
 * codes) are only included while the job is under way.
 */
async function serialise(job: Job) {
  const stops = await jobStops(job, job.run.stops);
  const byStop = new Map(job.scans.map((s) => [s.stopId, s]));
  const zoneIds = Array.from(new Set(stops.map((s) => s.zoneId).filter((z): z is string => Boolean(z))));
  const siteIds = Array.from(new Set(stops.map((s) => s.siteId).filter((z): z is string => Boolean(z))));
  const [zones, sites] = await Promise.all([
    prisma.siteZone.findMany({ where: { id: { in: zoneIds }, companyId: job.companyId }, select: { id: true, siteId: true, name: true, description: true, instructions: true, accessNotes: true } }),
    prisma.site.findMany({ where: { id: { in: siteIds }, companyId: job.companyId }, select: { id: true, name: true, address: true } }),
  ]);
  const active = job.status === "ACTIVE";
  return {
    id: job.id,
    code: job.run.code,
    name: job.run.name,
    date: job.date.toISOString().slice(0, 10),
    tour: job.tour,
    status: job.status,
    startedAt: job.startedAt,
    completedAt: job.completedAt,
    windowStart: job.windowStart,
    windowEnd: job.windowEnd,
    enforceOrder: job.enforceOrder,
    vehicle: job.run.vehicle ? { id: job.run.vehicle.id, code: job.run.vehicle.code, rego: job.run.vehicle.rego } : null,
    checkItems: VEHICLE_CHECK_ITEMS,
    sites,
    zones: zones.map((z) => ({ ...z, accessNotes: active ? z.accessNotes : null, hasAccessNotes: Boolean(z.accessNotes) })),
    stops: stops.map((s) => {
      const scan = byStop.get(s.id);
      return {
        id: s.id, name: s.name, address: s.address, instructions: s.instructions, method: s.method,
        siteId: s.siteId, siteName: s.siteName, zoneId: s.zoneId, zoneName: s.zoneName,
        latitude: s.latitude, longitude: s.longitude, radiusM: s.radiusM, requirePhoto: s.requirePhoto, requireNote: s.requireNote,
        status: scan?.status ?? "PENDING", at: scan?.at ?? null, note: scan?.note ?? null, scanMethod: scan?.method ?? null, flags: scan?.flags ?? [],
      };
    }),
  };
}

export async function GET(_req: Request, { params }: { params: { id: string } }) {
  const auth = await requireGuard();
  if ("error" in auth) return auth.error;
  const off = await moduleOff(auth.companyId, "security");
  if (off) return off;
  const job = await load(params.id, auth.guardId, auth.companyId);
  return job ? NextResponse.json(await serialise(job)) : jsonError("Patrol not found", 404);
}

const schema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("start"),
    check: z.object({ odometer: z.coerce.number().int().min(0).optional(), fuel: z.string().max(20).optional(), failed: z.array(z.string().max(60)).max(20), notes: z.string().trim().max(500).optional() }).optional(),
  }),
  // Older apps sent { action: "scan", stopId } for a tap check-in: treated as a manual check-in.
  scanBodySchema.partial({ method: true }).extend({ action: z.literal("scan"), stopId: z.string().min(1).optional() }),
  z.object({ action: z.literal("miss"), stopId: z.string().min(1), note: z.string().trim().min(3, "Say why this checkpoint was missed").max(300) }),
  z.object({ action: z.literal("complete") }),
]);

export async function POST(req: Request, { params }: { params: { id: string } }) {
  const auth = await requireGuard();
  if ("error" in auth) return auth.error;
  const off = await moduleOff(auth.companyId, "security");
  if (off) return off;
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return jsonError(parsed.error.issues[0]?.message || "validation", 400);
  const a = parsed.data;
  const job = await load(params.id, auth.guardId, auth.companyId);
  if (!job) return jsonError("Patrol not found", 404);
  let scan: unknown = undefined;

  if (a.action === "start") {
    if (job.status !== "SCHEDULED") return jsonError("This patrol has already been started.", 409);
    if (job.run.vehicle && !a.check) return jsonError("Complete the vehicle check before starting.", 400);
    // Jobs made before routes were fixed per job take the run's route now.
    const routeOrder = job.routeOrder.length ? job.routeOrder : await runRoute(job.runId);
    await prisma.$transaction([
      prisma.patrolJob.update({ where: { id: job.id }, data: { status: "ACTIVE", startedAt: new Date(), routeOrder } }),
      ...(job.run.vehicle && a.check
        ? [
            prisma.vehicleCheck.create({
              data: { companyId: auth.companyId, vehicleId: job.run.vehicle.id, guardId: auth.guardId, odometer: a.check.odometer, fuel: a.check.fuel, failed: a.check.failed, notes: a.check.notes },
            }),
            ...(a.check.odometer ? [prisma.vehicle.update({ where: { id: job.run.vehicle.id }, data: { odometer: a.check.odometer } })] : []),
          ]
        : []),
    ]);
  } else if (a.action === "complete") {
    if (job.status !== "ACTIVE") return jsonError("This patrol isn't in progress.", 409);
    await closeJob(job);
  } else if (a.action === "miss") {
    if (job.status !== "ACTIVE") return jsonError("Start the patrol first.", 409);
    const order = job.routeOrder.length ? job.routeOrder : await runRoute(job.runId);
    if (!order.includes(a.stopId)) return jsonError("That checkpoint isn't on this patrol.", 404);
    const existing = job.scans.find((s) => s.stopId === a.stopId);
    if (existing?.status === "SCANNED") return jsonError("That checkpoint has already been scanned.", 409);
    const cp = await prisma.checkpoint.findFirst({ where: { id: a.stopId, companyId: auth.companyId }, select: { name: true, site: { select: { name: true } }, zone: { select: { name: true } } } });
    const data = { status: "MISSED", note: a.note, at: new Date(), guardId: auth.guardId, flags: [] as string[] };
    await prisma.patrolScan.upsert({
      where: { jobId_stopId: { jobId: job.id, stopId: a.stopId } },
      update: data,
      create: { ...data, jobId: job.id, stopId: a.stopId, stopName: cp?.name ?? job.run.stops.find((s) => s.id === a.stopId)?.name ?? "Checkpoint", siteName: cp?.site?.name ?? null, zoneName: cp?.zone?.name ?? null },
    });
  } else {
    const r = await recordScan(scanInput(auth, { ...a, method: a.method ?? "MANUAL", checkpointId: a.checkpointId ?? a.stopId ?? null }, { jobId: job.id }));
    if (!r.ok) return jsonError(r.message, r.status, { code: r.code, checkpoint: r.checkpoint });
    scan = { duplicate: r.duplicate, flags: r.flags, checkpoint: r.checkpoint, at: r.at };
  }
  const fresh = await load(params.id, auth.guardId, auth.companyId);
  return NextResponse.json({ ...(await serialise(fresh as Job)), ...(scan ? { scan } : {}) });
}
