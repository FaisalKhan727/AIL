import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireAdmin } from "@/lib/api";
import { moduleOff } from "@/lib/server/modules";

// Sites with their patrol set-up counts, for the patrol wizard and the checkpoints tab.
export async function GET() {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  const off = await moduleOff(auth.companyId, "security");
  if (off) return off;
  const sites = await prisma.site.findMany({
    where: { companyId: auth.companyId },
    select: {
      id: true, name: true, address: true, active: true, clientId: true, latitude: true, longitude: true,
      client: { select: { name: true } },
      _count: { select: { zones: true, checkpoints: true, patrolRuns: true } },
    },
    orderBy: [{ active: "desc" }, { name: "asc" }],
  });
  return NextResponse.json(sites);
}
