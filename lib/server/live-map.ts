// What the Live operations map shows: locations with coordinates and their
// coverage right now, where on-duty staff clocked in, open alarms, and the
// latest checkpoint scan of each patrol in progress. Positions are where an
// event was recorded (clock-in, scan); there is no continuous tracking.
import { prisma } from "@/lib/prisma";
import { moduleOn } from "@/lib/server/modules";

export async function liveMap(companyId: string, now: Date = new Date()) {
  const security = await moduleOn(companyId, "security");
  const [sites, onShift, alarms, jobs] = await Promise.all([
    prisma.site.findMany({ where: { companyId, active: true }, select: { id: true, name: true, address: true, latitude: true, longitude: true, geofenceM: true } }),
    prisma.shift.findMany({
      where: { roster: { companyId }, status: { notIn: ["CANCELLED", "REJECTED"] }, startAt: { lte: now }, endAt: { gt: now } },
      select: { id: true, siteId: true, guardId: true, clockInAt: true, clockOutAt: true, clockInLat: true, clockInLng: true, clockInMethod: true, clockInDistanceM: true, offSite: true, guard: { select: { firstName: true, lastName: true } } },
    }),
    security ? prisma.alarm.findMany({ where: { companyId, status: { not: "RESOLVED" } }, select: { id: true, ref: true, siteId: true, type: true, priority: true, status: true } }) : Promise.resolve([]),
    security ? prisma.patrolJob.findMany({
      where: { companyId, status: "ACTIVE" },
      select: { id: true, guardId: true, run: { select: { code: true, name: true } }, stopCount: true, scans: { where: { lat: { not: null }, lng: { not: null } }, orderBy: { at: "desc" }, take: 1, select: { stopName: true, at: true, lat: true, lng: true } }, _count: { select: { scans: true } } },
    }) : Promise.resolve([]),
  ]);
  const jobGuards = await prisma.guard.findMany({ where: { companyId, id: { in: jobs.map((j) => j.guardId).filter((x): x is string => Boolean(x)) } }, select: { id: true, firstName: true, lastName: true } });
  const guardName = new Map(jobGuards.map((g) => [g.id, `${g.firstName} ${g.lastName}`]));
  const cover = new Map<string, { rostered: number; present: number }>();
  for (const s of onShift) {
    const c = cover.get(s.siteId) ?? { rostered: 0, present: 0 };
    c.rostered++;
    if (s.clockInAt && !s.clockOutAt) c.present++;
    cover.set(s.siteId, c);
  }
  const alarmsBy = new Map<string, number>();
  for (const a of alarms) alarmsBy.set(a.siteId, (alarmsBy.get(a.siteId) ?? 0) + 1);
  const located = sites.filter((s) => s.latitude != null && s.longitude != null);
  return {
    security,
    unlocated: sites.length - located.length,
    sites: located.map((s) => ({
      id: s.id, name: s.name, address: s.address, lat: s.latitude!, lng: s.longitude!, radius: s.geofenceM,
      rostered: cover.get(s.id)?.rostered ?? 0, present: cover.get(s.id)?.present ?? 0, alarms: alarmsBy.get(s.id) ?? 0,
    })),
    staff: onShift.filter((s) => s.clockInAt && !s.clockOutAt && s.clockInLat != null && s.clockInLng != null && s.guard).map((s) => ({
      shiftId: s.id, name: `${s.guard!.firstName} ${s.guard!.lastName}`, lat: s.clockInLat!, lng: s.clockInLng!, at: s.clockInAt!.toISOString(),
      method: s.clockInMethod, distanceM: s.clockInDistanceM, offSite: s.offSite, siteId: s.siteId,
    })),
    alarms: alarms.map((a) => ({ id: a.id, ref: a.ref, siteId: a.siteId, type: a.type, priority: a.priority, status: a.status })),
    patrols: jobs.filter((j) => j.scans[0]).map((j) => ({
      id: j.id, code: j.run.code, name: j.run.name, guard: j.guardId ? guardName.get(j.guardId) ?? null : null,
      lat: j.scans[0].lat!, lng: j.scans[0].lng!, stop: j.scans[0].stopName, at: j.scans[0].at.toISOString(), done: j._count.scans, total: j.stopCount,
    })),
  };
}
