import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireGuard } from "@/lib/api";
import { leaveBalancesFor } from "@/lib/server/hr";

export const dynamic = "force-dynamic";

/** The employee's own estimated balances, when the company shows them. */
export async function GET() {
  const auth = await requireGuard();
  if ("error" in auth) return auth.error;
  const guard = await prisma.guard.findUniqueOrThrow({ where: { id: auth.guardId }, select: { id: true, companyId: true, employmentType: true } });
  const r = await leaveBalancesFor(guard);
  if (!r.enabled) return NextResponse.json({ enabled: false, balances: [] });
  return NextResponse.json({ enabled: true, balances: r.balances.filter((b) => b.applies && b.known) });
}
