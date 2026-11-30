import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { fieldGuard, guardSites } from "@/lib/server/field-ops/common";
import { moduleOn } from "@/lib/server/modules";
import { hasFeature } from "@/lib/server/subscription";
import { pendingFor } from "@/lib/server/field-ops/post-orders";
import { formsFor } from "@/lib/server/field-ops/forms";
import { onSite } from "@/lib/field-ops/registers";

// The "Site" hub in the staff app: the locations this guard can log against
// right now, with what needs doing at each.
export async function GET() {
  const g = await fieldGuard();
  if ("error" in g) return g.error;
  const [sites, security, forms] = await Promise.all([
    guardSites(g.companyId, g.guardId, g.isSupervisor),
    moduleOn(g.companyId, "security"),
    hasFeature(g.companyId, "customForms"),
  ]);
  const ids = sites.map((s) => s.id);
  const [pending, formList, visitors] = await Promise.all([
    pendingFor(g.companyId, g.guardId, ids),
    forms ? formsFor(g.companyId, ids) : Promise.resolve([]),
    security && ids.length ? prisma.visitorLog.findMany({ where: { companyId: g.companyId, siteId: { in: ids }, signedOutAt: null }, select: { id: true, siteId: true, name: true, company: true, host: true, badgeNo: true, signedInAt: true, signedOutAt: true } }) : Promise.resolve([]),
  ]);
  const present = onSite(visitors);
  return NextResponse.json({
    security,
    forms,
    sites: sites.map((s) => ({
      ...s,
      pendingPostOrders: pending.filter((p) => (p as unknown as { siteId: string }).siteId === s.id).length,
      formCount: formList.filter((f) => !f.siteIds.length || f.siteIds.includes(s.id)).length,
      visitorsOnSite: present.filter((v) => v.siteId === s.id).length,
    })),
  });
}
