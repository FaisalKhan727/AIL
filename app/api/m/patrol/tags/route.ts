import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { jsonError, requireGuard } from "@/lib/api";
import { moduleOff } from "@/lib/server/modules";
import { audit } from "@/lib/server/audit";
import { registerTag } from "@/lib/server/patrol-setup";

async function supervisor(guardId: string) {
  return prisma.guard.findUnique({ where: { id: guardId }, select: { isSupervisor: true, firstName: true, lastName: true } });
}

/**
 * Supervisors register NFC tags from the staff app: the sites and their
 * checkpoints (?siteId= for one site's), with which have a tag.
 */
export async function GET(req: Request) {
  const auth = await requireGuard();
  if ("error" in auth) return auth.error;
  const off = await moduleOff(auth.companyId, "security");
  if (off) return off;
  if (!(await supervisor(auth.guardId))?.isSupervisor) return jsonError("Only supervisors can register tags.", 403);
  const siteId = new URL(req.url).searchParams.get("siteId");
  if (!siteId) {
    const sites = await prisma.site.findMany({ where: { companyId: auth.companyId, active: true, checkpoints: { some: {} } }, select: { id: true, name: true, _count: { select: { checkpoints: true } } }, orderBy: { name: "asc" } });
    return NextResponse.json({ sites });
  }
  const checkpoints = await prisma.checkpoint.findMany({
    where: { companyId: auth.companyId, siteId, active: true },
    select: { id: true, name: true, method: true, nfcUid: true, zone: { select: { name: true } } },
    orderBy: [{ position: "asc" }, { name: "asc" }],
  });
  return NextResponse.json({ checkpoints: checkpoints.map((c) => ({ id: c.id, name: c.name, method: c.method, zoneName: c.zone?.name ?? null, hasTag: Boolean(c.nfcUid) })) });
}

const schema = z.object({ checkpointId: z.string().min(1), uid: z.string().max(64).nullable() });

export async function POST(req: Request) {
  const auth = await requireGuard();
  if ("error" in auth) return auth.error;
  const off = await moduleOff(auth.companyId, "security");
  if (off) return off;
  const me = await supervisor(auth.guardId);
  if (!me?.isSupervisor) return jsonError("Only supervisors can register tags.", 403);
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return jsonError("validation", 400);
  const r = await registerTag(auth.companyId, parsed.data.checkpointId, parsed.data.uid);
  if (!r.ok) return jsonError(r.message, r.status);
  await audit({
    companyId: auth.companyId, actorType: "GUARD", actorId: auth.guardId, actorName: `${me.firstName} ${me.lastName}`,
    action: "patrol.tag_registered", targetType: "Checkpoint", targetId: parsed.data.checkpointId,
    summary: r.nfcUid ? `Registered an NFC tag to ${r.name}` : `Removed the NFC tag from ${r.name}`,
  });
  return NextResponse.json({ ok: true, hasTag: Boolean(r.nfcUid) });
}
