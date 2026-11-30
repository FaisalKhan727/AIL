import { NextResponse } from "next/server";
import { fieldGuard, guardSites } from "@/lib/server/field-ops/common";
import { postOrdersForGuard } from "@/lib/server/field-ops/post-orders";

// Post orders at the guard's locations (or one, with ?siteId=), with which
// ones still need acknowledging. The staff app checks this before clock-in.
export async function GET(req: Request) {
  const g = await fieldGuard();
  if ("error" in g) return g.error;
  const siteId = new URL(req.url).searchParams.get("siteId");
  const sites = await guardSites(g.companyId, g.guardId, false, new Date());
  const ids = sites.map((s) => s.id).filter((id) => !siteId || id === siteId);
  const orders = await postOrdersForGuard(g.companyId, g.guardId, ids);
  const names = new Map(sites.map((s) => [s.id, s.name]));
  return NextResponse.json({
    orders: orders.map((o) => ({ ...o, siteName: names.get(o.siteId) ?? "" })),
    pendingSiteIds: [...new Set(orders.filter((o) => o.needsAck).map((o) => o.siteId))],
  });
}
