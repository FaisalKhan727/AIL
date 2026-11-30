import { NextResponse } from "next/server";
import { moduleOff } from "@/lib/server/modules";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { jsonError, requireAdmin } from "@/lib/api";
import { jobBillable } from "@/lib/ops";
import { zDate, zOptId } from "@/lib/server/crud";
import { dateOnly, lookups } from "@/lib/server/ops";
import { companyTz } from "@/lib/server/inspections";
import { manualWindow, runRoute } from "@/lib/server/patrol";
import { jobRouteOrder } from "@/lib/patrol/schedule";
import { isLateTour } from "@/lib/patrol/report";

export async function GET(req: Request) {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  const off = await moduleOff(auth.companyId, "security");
  if (off) return off;
  const sp = new URL(req.url).searchParams;
  const now = Date.now();
  const from = sp.get("from") ? dateOnly(sp.get("from") as string) : new Date(now - 14 * 86_400_000);
  const to = sp.get("to") ? dateOnly(sp.get("to") as string) : new Date(now + 14 * 86_400_000);
  const [jobs, look] = await Promise.all([
    prisma.patrolJob.findMany({
      where: { companyId: auth.companyId, date: { gte: from, lte: to } },
      include: {
        run: { select: { code: true, name: true, client: { select: { name: true } }, vehicle: { select: { code: true, rego: true } } } },
        scans: { select: { status: true, flags: true } },
        _count: { select: { alerts: true } },
      },
      orderBy: [{ date: "desc" }, { run: { code: "asc" } }, { tour: "asc" }],
    }),
    lookups(auth.companyId),
  ]);
  return NextResponse.json({
    jobs: jobs.map((j) => {
      const scanned = j.scans.filter((s) => s.status === "SCANNED").length;
      const { scans, _count, ...rest } = j;
      return {
        ...rest,
        guardName: look.guardName(j.guardId),
        scanned,
        missed: scans.filter((s) => s.status === "MISSED").length,
        flagged: scans.filter((s) => s.flags.some((f) => f !== "OFFLINE" && f !== "AUTO_MISSED")).length,
        late: isLateTour(j, new Date()),
        alerts: _count.alerts,
        billable: jobBillable({ status: j.status, rate: Number(j.rate), stopCount: j.stopCount, scanned }),
      };
    }),
    guards: look.guards.filter((g) => g.active).map((g) => ({ id: g.id, name: g.name })),
  });
}

const schema = z.object({ runId: z.string().min(1), date: zDate, guardId: zOptId, tour: z.coerce.number().int().min(1).max(24).optional() });

export async function POST(req: Request) {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  const off = await moduleOff(auth.companyId, "security");
  if (off) return off;
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return jsonError(parsed.error.issues[0]?.message || "validation", 400);
  const d = parsed.data;
  const tour = d.tour ?? 1;
  const [run, guard, clash] = await Promise.all([
    prisma.patrolRun.findFirst({ where: { id: d.runId, companyId: auth.companyId } }),
    d.guardId ? prisma.guard.findFirst({ where: { id: d.guardId, companyId: auth.companyId, active: true } }) : null,
    prisma.patrolJob.findFirst({ where: { runId: d.runId, date: d.date, tour } }),
  ]);
  if (!run) return jsonError("run not found", 404);
  if (d.guardId && !guard) return jsonError("guard not found", 404);
  const route = await runRoute(run.id);
  if (route.length === 0) return jsonError("This patrol has no checkpoints yet.", 400);
  if (clash) return jsonError(`${run.code} is already scheduled for that date${tour > 1 ? ` (tour ${tour})` : ""}.`, 409);
  const date = d.date.toISOString().slice(0, 10);
  const routeOrder = jobRouteOrder(route, run.randomise, { runId: run.id, date, tour });
  const w = manualWindow(run, date, await companyTz(auth.companyId));
  const job = await prisma.patrolJob.create({
    data: {
      companyId: auth.companyId, runId: run.id, date: d.date, tour, guardId: d.guardId ?? null, stopCount: routeOrder.length, rate: run.rate,
      routeOrder, enforceOrder: run.enforceOrder, windowStart: w?.start ?? null, windowEnd: w?.end ?? null,
    },
  });
  return NextResponse.json(job, { status: 201 });
}
