import { NextResponse } from "next/server";
import { moduleOff } from "@/lib/server/modules";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { jsonError, requireAdmin } from "@/lib/api";
import { jobBillable } from "@/lib/ops";
import { jobInclude, jobStops } from "@/lib/server/patrol";
import { closeJob, reopenJob } from "@/lib/server/patrol-scan";
import { lookups } from "@/lib/server/ops";
import { getSettingValue } from "@/lib/server/licences";
import { auditAdmin } from "@/lib/server/audit";

// One job with everything the runsheet and the job report need.
export async function GET(_req: Request, { params }: { params: { id: string } }) {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  const off = await moduleOff(auth.companyId, "security");
  if (off) return off;
  const job = await prisma.patrolJob.findFirst({ where: { id: params.id, companyId: auth.companyId }, include: jobInclude });
  if (!job) return jsonError("not found", 404);
  const [look, company, stops] = await Promise.all([lookups(auth.companyId), getSettingValue(auth.companyId, "company_name"), jobStops(job, job.run.stops)]);
  const scanned = job.scans.filter((s) => s.status === "SCANNED").length;
  const scans = job.scans.map(({ photo, ...s }) => ({ ...s, photoId: photo?.id ?? null, guardName: look.guardName(s.guardId) }));
  return NextResponse.json({
    ...job,
    run: { ...job.run, stops },
    stops,
    scans,
    scanned,
    missed: job.scans.filter((s) => s.status === "MISSED").length,
    billable: jobBillable({ status: job.status, rate: Number(job.rate), stopCount: job.stopCount, scanned }),
    guardName: look.guardName(job.guardId),
    companyName: company || "",
  });
}

const schema = z.object({
  guardId: z.string().nullable().optional(),
  // "close" lets the office finish a job a guard forgot to complete.
  action: z.enum(["close", "reopen"]).optional(),
});

export async function PATCH(req: Request, { params }: { params: { id: string } }) {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  const off = await moduleOff(auth.companyId, "security");
  if (off) return off;
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return jsonError("validation", 400);
  const job = await prisma.patrolJob.findFirst({ where: { id: params.id, companyId: auth.companyId } });
  if (!job) return jsonError("not found", 404);
  if (job.invoiceId) return jsonError("This job has been invoiced and can't be changed.", 409);
  const d = parsed.data;

  if (d.guardId !== undefined && d.guardId) {
    const g = await prisma.guard.findFirst({ where: { id: d.guardId, companyId: auth.companyId, active: true } });
    if (!g) return jsonError("guard not found", 404);
  }
  if (d.guardId !== undefined) await prisma.patrolJob.update({ where: { id: job.id }, data: { guardId: d.guardId || null } });
  if (d.action === "close") {
    if (!["ACTIVE", "SCHEDULED"].includes(job.status)) return jsonError("This job is already closed.", 409);
    const r = await closeJob(job);
    await auditAdmin(auth, "patrol.job_closed", { targetType: "PatrolJob", targetId: job.id, summary: `Closed a patrol job (${r.scanned} scanned, ${r.missed} missed)` });
  }
  if (d.action === "reopen") {
    if (!["COMPLETED", "PARTIAL", "MISSED"].includes(job.status)) return jsonError("This job isn't closed.", 409);
    await reopenJob(job);
    await auditAdmin(auth, "patrol.job_reopened", { targetType: "PatrolJob", targetId: job.id, summary: "Reopened a patrol job" });
  }
  return NextResponse.json({ ok: true });
}

export async function DELETE(_req: Request, { params }: { params: { id: string } }) {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  const off = await moduleOff(auth.companyId, "security");
  if (off) return off;
  const job = await prisma.patrolJob.findFirst({ where: { id: params.id, companyId: auth.companyId } });
  if (!job) return jsonError("not found", 404);
  if (job.status !== "SCHEDULED") return jsonError("Only jobs that haven't started can be removed.", 409);
  await prisma.patrolJob.delete({ where: { id: job.id } });
  return NextResponse.json({ ok: true });
}
