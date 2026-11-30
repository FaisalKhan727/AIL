import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { jsonError, requireAdmin } from "@/lib/api";

// Change history for a roster (or one shift with ?shiftId=), newest first.
export async function GET(req: Request, { params }: { params: { rosterId: string } }) {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  const roster = await prisma.roster.findFirst({ where: { id: params.rosterId, companyId: auth.companyId }, select: { id: true } });
  if (!roster) return jsonError("not found", 404);
  const shiftId = new URL(req.url).searchParams.get("shiftId");
  const rows = await prisma.shiftChange.findMany({
    where: { companyId: auth.companyId, ...(shiftId ? { shiftId } : { OR: [{ rosterId: roster.id }, { shift: { rosterId: roster.id } }] }) },
    orderBy: { at: "desc" },
    take: 200,
  });
  return NextResponse.json(rows);
}
