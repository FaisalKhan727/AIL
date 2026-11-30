import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { jsonError, requireAdmin } from "@/lib/api";
import { moduleOff } from "@/lib/server/modules";
import { auditAdmin } from "@/lib/server/audit";
import { newCheckpointToken } from "@/lib/patrol/tokens";
import { checkpointData, checkpointSchema, checkpointSelect } from "@/lib/server/patrol-setup";

// Checkpoints at a site (?siteId=), or all of the company's.
export async function GET(req: Request) {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  const off = await moduleOff(auth.companyId, "security");
  if (off) return off;
  const siteId = new URL(req.url).searchParams.get("siteId");
  const rows = await prisma.checkpoint.findMany({
    where: { companyId: auth.companyId, ...(siteId ? { siteId } : {}) },
    select: { ...checkpointSelect, site: { select: { name: true } }, zone: { select: { name: true } } },
    orderBy: [{ siteId: "asc" }, { position: "asc" }, { name: "asc" }],
  });
  return NextResponse.json(rows);
}

export async function POST(req: Request) {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  const off = await moduleOff(auth.companyId, "security");
  if (off) return off;
  const parsed = checkpointSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return jsonError(parsed.error.issues[0]?.message || "validation", 400);
  const checked = await checkpointData(auth.companyId, parsed.data);
  if ("error" in checked) return jsonError(checked.error, checked.status);
  const d = checked.data as typeof parsed.data;
  const position = d.position ?? (await prisma.checkpoint.count({ where: { siteId: d.siteId } }));
  const cp = await prisma.checkpoint.create({ data: { ...d, position, companyId: auth.companyId, qrCode: newCheckpointToken() }, select: checkpointSelect });
  await auditAdmin(auth, "patrol.checkpoint_created", { targetType: "Checkpoint", targetId: cp.id, summary: `Added checkpoint ${cp.name}`, meta: { method: cp.method, nfc: Boolean(cp.nfcUid) } });
  return NextResponse.json(cp, { status: 201 });
}
