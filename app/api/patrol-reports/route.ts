import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { jsonError, requireAdmin } from "@/lib/api";
import { moduleOff } from "@/lib/server/modules";
import { dateOnly } from "@/lib/server/ops";
import { patrolReport } from "@/lib/patrol/report";

// Patrol performance for a period, per client (and per run): completion,
// missed checkpoints, late tours and time between checkpoints.
export async function GET(req: Request) {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  const off = await moduleOff(auth.companyId, "security");
  if (off) return off;
  const sp = new URL(req.url).searchParams;
  const from = sp.get("from");
  const to = sp.get("to");
  if (!from || !to || !/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to)) return jsonError("from and to must be yyyy-MM-dd", 400);
  const clientId = sp.get("clientId") || undefined;
  const jobs = await prisma.patrolJob.findMany({
    where: { companyId: auth.companyId, date: { gte: dateOnly(from), lte: dateOnly(to) }, status: { not: "SCHEDULED" }, ...(clientId ? { run: { clientId } } : {}) },
    select: {
      id: true, status: true, stopCount: true, windowStart: true, startedAt: true,
      run: { select: { id: true, code: true, name: true, clientId: true, client: { select: { name: true, slaPatrolPct: true } } } },
      scans: { select: { stopId: true, stopName: true, status: true, at: true, flags: true } },
    },
  });
  // Tours that never started are counted too (as late, with nothing scanned).
  const notStarted = await prisma.patrolJob.findMany({
    where: { companyId: auth.companyId, date: { gte: dateOnly(from), lte: dateOnly(to) }, status: "SCHEDULED", windowStart: { lt: new Date() }, ...(clientId ? { run: { clientId } } : {}) },
    select: { id: true, status: true, stopCount: true, windowStart: true, startedAt: true, run: { select: { id: true, code: true, name: true, clientId: true, client: { select: { name: true, slaPatrolPct: true } } } } },
  });
  const all = [...jobs, ...notStarted.map((j) => ({ ...j, scans: [] }))];
  const group = <K extends string>(key: (j: (typeof all)[number]) => K) => {
    const m = new Map<K, typeof all>();
    for (const j of all) m.set(key(j), [...(m.get(key(j)) ?? []), j]);
    return m;
  };
  const clients = Array.from(group((j) => j.run.clientId ?? "none").entries()).map(([id, js]) => ({
    clientId: id === "none" ? null : id,
    clientName: js[0].run.client?.name ?? "No client",
    slaPct: js[0].run.client?.slaPatrolPct ?? null,
    ...patrolReport(js),
    runs: Array.from(group((j) => j.run.id).entries()).filter(([, rs]) => rs.some((r) => js.includes(r))).map(([runId, rs]) => ({ runId, code: rs[0].run.code, name: rs[0].run.name, ...patrolReport(rs.filter((r) => js.includes(r))) })),
  })).sort((a, b) => a.clientName.localeCompare(b.clientName));
  return NextResponse.json({ from, to, totals: patrolReport(all), clients });
}
