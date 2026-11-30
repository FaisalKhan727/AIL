import { NextResponse } from "next/server";
import { moduleOff } from "@/lib/server/modules";
import { prisma } from "@/lib/prisma";
import { jsonError, requireAdmin } from "@/lib/api";
import { auditAdmin } from "@/lib/server/audit";
import { generateScheduledJobs, refsOk, runColumns, runInclude, runSchema, writeRunLinks } from "@/lib/server/patrol";

export async function GET(_req: Request, { params }: { params: { id: string } }) {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  const off = await moduleOff(auth.companyId, "security");
  if (off) return off;
  const run = await prisma.patrolRun.findFirst({ where: { id: params.id, companyId: auth.companyId }, include: runInclude });
  return run ? NextResponse.json(run) : jsonError("not found", 404);
}

export async function PATCH(req: Request, { params }: { params: { id: string } }) {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  const off = await moduleOff(auth.companyId, "security");
  if (off) return off;
  const run = await prisma.patrolRun.findFirst({ where: { id: params.id, companyId: auth.companyId }, include: { sites: true } });
  if (!run) return jsonError("not found", 404);
  const parsed = runSchema.partial().safeParse(await req.json().catch(() => null));
  if (!parsed.success) return jsonError(parsed.error.issues[0]?.message || "validation", 400);
  const d = parsed.data;
  // Checkpoints must be at the run's sites, whether or not the sites change now.
  const bad = await refsOk(auth.companyId, { ...d, siteIds: d.siteIds ?? (d.route ? run.sites.map((s) => s.siteId) : undefined) });
  if (bad) return jsonError(bad, 400);
  if (d.code && d.code !== run.code && (await prisma.patrolRun.findFirst({ where: { companyId: auth.companyId, code: d.code, id: { not: run.id } } }))) return jsonError(`Patrol ${d.code} already exists. Use another number.`, 409);

  // Jobs already created keep their own checkpoint order; new jobs use the new route.
  await prisma.$transaction(async (tx) => {
    await tx.patrolRun.update({ where: { id: run.id }, data: runColumns(d) });
    await writeRunLinks(tx, run.id, d);
  });
  await auditAdmin(auth, "patrol.run_updated", { targetType: "PatrolRun", targetId: run.id, summary: `Updated patrol ${d.code ?? run.code}`, meta: { fields: Object.keys(d) } });
  const fresh = await prisma.patrolRun.findUniqueOrThrow({ where: { id: run.id }, include: runInclude });
  if (fresh.active && fresh.toursPerDay > 0) await generateScheduledJobs(auth.companyId, { runId: run.id });
  return NextResponse.json(fresh);
}

export async function DELETE(_req: Request, { params }: { params: { id: string } }) {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  const off = await moduleOff(auth.companyId, "security");
  if (off) return off;
  const run = await prisma.patrolRun.findFirst({ where: { id: params.id, companyId: auth.companyId }, include: { _count: { select: { jobs: true } } } });
  if (!run) return jsonError("not found", 404);
  if (run._count.jobs > 0) return jsonError("This run has job history. Make it inactive instead of deleting it.", 409);
  await prisma.patrolRun.delete({ where: { id: run.id } });
  await auditAdmin(auth, "patrol.run_deleted", { targetType: "PatrolRun", targetId: run.id, summary: `Deleted patrol ${run.code} ${run.name}` });
  return NextResponse.json({ ok: true });
}
