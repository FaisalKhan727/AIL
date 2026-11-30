import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { hasHrAccess, requireEmployee } from "@/lib/server/hr";

export const dynamic = "force-dynamic";

/**
 * What happened to and around this person: shift changes (every admin), and
 * audit events about them (owners and admins with HR access, since the log
 * includes HR actions).
 */
export async function GET(_req: Request, { params }: { params: { id: string } }) {
  const r = await requireEmployee(params.id, { hr: false });
  if ("error" in r) return r.error;
  const { auth, guard } = r;
  const seeAudit = auth.role === "OWNER" || (await hasHrAccess(auth));
  const shiftIds = (await prisma.shift.findMany({ where: { guardId: guard.id }, select: { id: true }, orderBy: { startAt: "desc" }, take: 500 })).map((s) => s.id);
  const [changes, events] = await Promise.all([
    prisma.shiftChange.findMany({ where: { companyId: auth.companyId, shiftId: { in: shiftIds } }, orderBy: { at: "desc" }, take: 100, select: { id: true, at: true, actor: true, action: true, summary: true, shiftId: true } }),
    seeAudit
      ? prisma.auditEvent.findMany({
          where: { companyId: auth.companyId, OR: [{ targetId: guard.id }, { actorType: "GUARD", actorId: guard.id }] },
          orderBy: { at: "desc" }, take: 150,
          select: { id: true, at: true, actorType: true, actorName: true, action: true, summary: true },
        })
      : Promise.resolve(null),
  ]);
  return NextResponse.json({ auditVisible: seeAudit, events, shiftChanges: changes });
}
