import { NextResponse } from "next/server";
import { moduleOff } from "@/lib/server/modules";
import { prisma } from "@/lib/prisma";
import { jsonError, requireAdmin } from "@/lib/api";
import { auditAdmin } from "@/lib/server/audit";
import { generateScheduledJobs, refsOk, runColumns, runInclude, runSchema, writeRunLinks } from "@/lib/server/patrol";

export async function GET() {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  const off = await moduleOff(auth.companyId, "security");
  if (off) return off;
  const runs = await prisma.patrolRun.findMany({ where: { companyId: auth.companyId }, include: runInclude, orderBy: [{ active: "desc" }, { code: "asc" }] });
  return NextResponse.json(runs);
}

export async function POST(req: Request) {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  const off = await moduleOff(auth.companyId, "security");
  if (off) return off;
  const parsed = runSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return jsonError(parsed.error.issues[0]?.message || "validation", 400);
  const d = parsed.data;
  const bad = await refsOk(auth.companyId, d);
  if (bad) return jsonError(bad, 400);
  if (await prisma.patrolRun.findFirst({ where: { companyId: auth.companyId, code: d.code } })) return jsonError(`Patrol ${d.code} already exists. Use another number.`, 409);
  const run = await prisma.$transaction(async (tx) => {
    const r = await tx.patrolRun.create({ data: { ...runColumns(d), companyId: auth.companyId } });
    await writeRunLinks(tx, r.id, d);
    return r;
  });
  await auditAdmin(auth, "patrol.run_created", { targetType: "PatrolRun", targetId: run.id, summary: `Created patrol ${run.code} ${run.name}`, meta: { sites: d.siteIds?.length ?? 0, checkpoints: d.route?.length ?? 0, toursPerDay: run.toursPerDay } });
  if (run.active && run.toursPerDay > 0) await generateScheduledJobs(auth.companyId, { runId: run.id });
  const fresh = await prisma.patrolRun.findUniqueOrThrow({ where: { id: run.id }, include: runInclude });
  return NextResponse.json(fresh, { status: 201 });
}
