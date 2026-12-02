import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { jsonError } from "@/lib/api";
import { audit } from "@/lib/server/audit";
import { guarded, portalScope, requireClientSection } from "@/lib/server/client-portal";

const schema = z.object({ action: z.literal("withdraw") });

/** The client withdraws their own open hours query; the shift goes back to waiting for approval. */
export async function POST(req: Request, { params }: { params: { id: string } }) {
  const auth = await requireClientSection("timesheets");
  if ("error" in auth) return auth.error;
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return jsonError("Unknown action.", 400);
  return guarded(async () => {
    const scope = await portalScope(auth);
    const q = await prisma.clientHoursQuery.findFirst({ where: { id: params.id, companyId: auth.companyId, clientId: auth.clientId, shift: { siteId: { in: scope.siteIds } } }, select: { id: true, shiftId: true, status: true } });
    if (!q) return jsonError("not found", 404);
    const done = await prisma.$transaction(async (tx) => {
      const u = await tx.clientHoursQuery.updateMany({ where: { id: q.id, status: "OPEN" }, data: { status: "WITHDRAWN", decidedAt: new Date(), decidedBy: auth.name.slice(0, 120) } });
      if (!u.count) return false;
      await tx.clientShiftApproval.updateMany({ where: { shiftId: q.shiftId, companyId: auth.companyId, status: "QUERIED" }, data: { status: "PENDING" } });
      return true;
    });
    if (!done) return jsonError("This request has already been answered.", 409);
    await audit({ companyId: auth.companyId, actorType: "CLIENT", actorId: auth.userId, actorName: auth.name, action: "client_timesheet.query_withdrawn", targetType: "SHIFT", targetId: q.shiftId, summary: `${scope.client.name} withdrew their hours query`, meta: { queryId: q.id } });
    return NextResponse.json({ ok: true });
  });
}
