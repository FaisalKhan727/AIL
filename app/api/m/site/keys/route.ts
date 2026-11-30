import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { fieldGuard, guardSite } from "@/lib/server/field-ops/common";
import { assetsAt } from "@/lib/server/field-ops/registers";

// Keys, cards, radios and equipment held at one location, with who has them.
export async function GET(req: Request) {
  const g = await fieldGuard("security");
  if ("error" in g) return g.error;
  const siteId = new URL(req.url).searchParams.get("siteId") ?? "";
  const site = await guardSite(g, siteId);
  if ("error" in site) return site.error;
  const [assets, staff] = await Promise.all([
    assetsAt(g.companyId, [siteId]),
    prisma.guard.findMany({ where: { companyId: g.companyId, active: true }, select: { id: true, firstName: true, lastName: true }, orderBy: { firstName: "asc" }, take: 1000 }),
  ]);
  return NextResponse.json({
    site: { id: site.id, name: site.name },
    assets: assets.filter((a) => a.active || a.loan),
    staff: staff.map((s) => ({ id: s.id, name: `${s.firstName} ${s.lastName}` })),
  });
}
