import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireGuard } from "@/lib/api";
import { refLabel } from "@/lib/ops";
import { todayFor } from "@/lib/server/ops";
import { moduleOn } from "@/lib/server/modules";
import { getPaySettings } from "@/lib/server/payroll";
import { enrolMandatory, installLibrary, syncTrainingSoon } from "@/lib/server/training";

// Everything a guard has to action besides rostered shifts.
export async function GET() {
  const auth = await requireGuard();
  if ("error" in auth) return auth.error;
  // Mandatory training shows up for staff without anyone having to assign it.
  await syncTrainingSoon(`g:${auth.guardId}`, async () => {
    await installLibrary(auth.companyId);
    await enrolMandatory(auth.companyId, { guardIds: [auth.guardId] });
  });
  const today = todayFor((await getPaySettings(auth.companyId)).tz);
  const yesterday = new Date(today.getTime() - 86_400_000);
  const security = await moduleOn(auth.companyId, "security");
  const none = Promise.resolve([]);
  const [alarms, jobs, enrollments, sites, me] = await Promise.all([
    !security ? none as Promise<never[]> : prisma.alarm.findMany({ where: { guardId: auth.guardId, status: { in: ["DISPATCHED", "EN_ROUTE", "ON_SCENE"] } }, orderBy: { dispatchedAt: "desc" } }),
    // Tonight's runs, plus anything still open from last night (runs cross midnight).
    !security ? none as Promise<never[]> : prisma.patrolJob.findMany({
      where: { guardId: auth.guardId, OR: [{ date: today }, { date: yesterday, status: { in: ["SCHEDULED", "ACTIVE"] } }, { status: "ACTIVE" }] },
      include: { run: { select: { code: true, name: true } }, scans: { select: { status: true } } },
      orderBy: { date: "asc" },
    }),
    prisma.enrollment.findMany({ where: { guardId: auth.guardId }, include: { course: { select: { title: true, category: true, mandatory: true, active: true } } }, orderBy: { createdAt: "desc" } }),
    prisma.site.findMany({ where: { companyId: auth.companyId, active: true }, select: { id: true, name: true, address: true }, orderBy: { name: "asc" } }),
    prisma.guard.findUnique({ where: { id: auth.guardId }, select: { isSupervisor: true } }),
  ]);
  const siteById = new Map(sites.map((s) => [s.id, s]));
  return NextResponse.json({
    security,
    dispatches: alarms.map((a) => ({
      id: a.id, ref: refLabel("ALM", a.ref), type: a.type, priority: a.priority, zone: a.zone, status: a.status, etaMins: a.etaMins,
      dispatchedAt: a.dispatchedAt, site: siteById.get(a.siteId) ?? { name: "Site", address: "" },
    })),
    patrols: jobs.map((j) => ({
      id: j.id, code: j.run.code, name: j.run.name, date: j.date.toISOString().slice(0, 10), status: j.status, stopCount: j.stopCount,
      done: j.scans.length,
    })),
    training: enrollments.filter((e) => e.course.active).map((e) => ({ id: e.id, title: e.course.title, category: e.course.category, mandatory: e.course.mandatory, status: e.status, score: e.score, dueAt: e.dueAt, expiresAt: e.expiresAt })),
    sites,
    isSupervisor: Boolean(me?.isSupervisor),
  });
}
