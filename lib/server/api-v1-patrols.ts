// Read-only patrol data in the public API (scope patrols:read): patrols
// (runs with their sites and route) and patrol jobs with their checkpoint
// scans. Checkpoint tokens and NFC tag ids are never exposed.
import { NextResponse } from "next/server";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { moduleOn } from "@/lib/server/modules";
import { afterId, iso, isoDateParam, notFound, num, pageOf, readPage, v1Error, type ApiContext } from "@/lib/server/api-v1";

async function off(ctx: ApiContext) {
  return (await moduleOn(ctx.companyId, "security")) ? null : v1Error("not_found", "Patrols are switched off for this company.", 404);
}

const runSelect = {
  id: true, code: true, name: true, clientId: true, vehicleId: true, rate: true, active: true, enforceOrder: true, randomise: true,
  toursPerDay: true, windowStart: true, windowEnd: true, days: true,
  sites: { orderBy: { position: "asc" }, select: { siteId: true } },
  routeItems: { orderBy: { position: "asc" }, select: { position: true, minDwellMins: true, checkpoint: { select: { id: true, name: true, method: true, siteId: true, zoneId: true, latitude: true, longitude: true, zone: { select: { name: true } } } } } },
} satisfies Prisma.PatrolRunSelect;
type RunRow = Prisma.PatrolRunGetPayload<{ select: typeof runSelect }>;
const runOut = (r: RunRow) => ({
  id: r.id, object: "patrol", code: r.code, name: r.name, clientId: r.clientId, vehicleId: r.vehicleId, ratePerTour: num(r.rate), active: r.active,
  enforceOrder: r.enforceOrder, randomiseOrder: r.randomise,
  schedule: { toursPerDay: r.toursPerDay, windowStart: r.windowStart, windowEnd: r.windowEnd, daysOfWeek: r.days },
  siteIds: r.sites.map((s) => s.siteId),
  route: r.routeItems.map((i) => ({
    position: i.position, minDwellMins: i.minDwellMins,
    checkpoint: { id: i.checkpoint.id, name: i.checkpoint.name, method: i.checkpoint.method, siteId: i.checkpoint.siteId, zoneId: i.checkpoint.zoneId, zoneName: i.checkpoint.zone?.name ?? null, latitude: i.checkpoint.latitude, longitude: i.checkpoint.longitude },
  })),
});

export async function listPatrols(ctx: ApiContext) {
  const o = await off(ctx);
  if (o) return o;
  const page = readPage(ctx.url);
  if (page instanceof NextResponse) return page;
  const clientId = ctx.url.searchParams.get("clientId");
  const rows = await prisma.patrolRun.findMany({ where: { companyId: ctx.companyId, ...(clientId ? { clientId } : {}), ...afterId(page) }, orderBy: { id: "asc" }, take: page.limit + 1, select: runSelect });
  return pageOf(rows, page.limit, (r) => [r.id], runOut);
}

const jobSelect = {
  id: true, runId: true, date: true, tour: true, guardId: true, status: true, stopCount: true, startedAt: true, completedAt: true, windowStart: true, windowEnd: true, invoiceId: true,
  run: { select: { code: true, name: true, clientId: true } },
  scans: { orderBy: { at: "asc" }, select: { stopId: true, stopName: true, siteName: true, zoneName: true, status: true, method: true, at: true, lat: true, lng: true, accuracyM: true, flags: true, note: true } },
} satisfies Prisma.PatrolJobSelect;
type JobRow = Prisma.PatrolJobGetPayload<{ select: typeof jobSelect }>;
const jobOut = (j: JobRow) => ({
  id: j.id, object: "patrol_job", patrolId: j.runId, patrolCode: j.run.code, patrolName: j.run.name, clientId: j.run.clientId,
  date: j.date.toISOString().slice(0, 10), tour: j.tour, employeeId: j.guardId, status: j.status,
  windowStart: iso(j.windowStart), windowEnd: iso(j.windowEnd), startedAt: iso(j.startedAt), completedAt: iso(j.completedAt), invoiceId: j.invoiceId,
  checkpoints: j.stopCount, scanned: j.scans.filter((s) => s.status === "SCANNED").length, missed: j.scans.filter((s) => s.status === "MISSED").length,
  scans: j.scans.map((s) => ({
    checkpointId: s.stopId, checkpointName: s.stopName, siteName: s.siteName, zoneName: s.zoneName, status: s.status, method: s.method,
    at: iso(s.at), latitude: s.lat, longitude: s.lng, accuracyMetres: s.accuracyM, flags: s.flags, note: s.note,
  })),
});

export async function listPatrolJobs(ctx: ApiContext) {
  const o = await off(ctx);
  if (o) return o;
  const page = readPage(ctx.url);
  if (page instanceof NextResponse) return page;
  const from = isoDateParam(ctx.url, "from");
  const to = isoDateParam(ctx.url, "to");
  if (from === "invalid" || to === "invalid") return v1Error("invalid_request", "from and to must be dates (yyyy-MM-dd).", 400);
  const status = ctx.url.searchParams.get("status");
  const clientId = ctx.url.searchParams.get("clientId");
  const rows = await prisma.patrolJob.findMany({
    where: {
      companyId: ctx.companyId,
      ...(from || to ? { date: { ...(from ? { gte: from } : {}), ...(to ? { lte: to } : {}) } } : {}),
      ...(status ? { status } : {}), ...(clientId ? { run: { clientId } } : {}), ...afterId(page),
    },
    orderBy: { id: "asc" }, take: page.limit + 1, select: jobSelect,
  });
  return pageOf(rows, page.limit, (r) => [r.id], jobOut);
}

export async function getPatrolJob(ctx: ApiContext, id: string) {
  const o = await off(ctx);
  if (o) return o;
  const j = await prisma.patrolJob.findFirst({ where: { id, companyId: ctx.companyId }, select: jobSelect });
  return j ? NextResponse.json({ data: jobOut(j) }) : notFound("Patrol job");
}
