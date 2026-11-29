import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { jsonError, requireAdmin } from "@/lib/api";
import { runAbnCheck } from "@/lib/server/labour-hire";

export async function POST(_req: Request, { params }: { params: { id: string } }) {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  const sub = await prisma.subcontractor.findFirst({ where: { id: params.id, companyId: auth.companyId } });
  if (!sub) return jsonError("not found", 404);
  return NextResponse.json(await runAbnCheck(sub.id));
}
