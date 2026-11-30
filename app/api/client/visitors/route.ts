import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireClient } from "@/lib/api";
import { addDayKey, dayParam, guarded, localMidnight, portalScope, todayKey } from "@/lib/server/client-portal";
import { portalFieldOps } from "@/lib/server/field-ops/portal";

// Visitor log at the client's locations (only when the company shares it):
// who is on site now and sign-ins over a range of local days. Visitors'
// phone numbers and photos are not shared.
export async function GET(req: Request) {
  const auth = await requireClient();
  if ("error" in auth) return auth.error;
  return guarded(async () => {
    if (!(await portalFieldOps(auth.companyId)).visitorLog) return NextResponse.json({ error: "The visitor log isn't shared in this portal." }, { status: 404 });
    const scope = await portalScope(auth);
    const q = new URL(req.url).searchParams;
    const to = dayParam(q.get("to"), todayKey(scope.tz));
    const from = dayParam(q.get("from"), addDayKey(to, -6));
    const select = { id: true, siteId: true, name: true, company: true, host: true, purpose: true, badgeNo: true, vehicleRego: true, signedInAt: true, signedOutAt: true } as const;
    const [present, rows] = scope.siteIds.length ? await Promise.all([
      prisma.visitorLog.findMany({ where: { companyId: auth.companyId, siteId: { in: scope.siteIds }, signedOutAt: null }, select, orderBy: { signedInAt: "asc" }, take: 500 }),
      prisma.visitorLog.findMany({ where: { companyId: auth.companyId, siteId: { in: scope.siteIds }, signedInAt: { gte: localMidnight(from, scope.tz), lt: localMidnight(addDayKey(to, 1), scope.tz) } }, select, orderBy: { signedInAt: "desc" }, take: 1000 }),
    ]) : [[], []];
    const names = new Map(scope.sites.map((s) => [s.id, s.name]));
    const out = (v: (typeof rows)[number]) => ({ ...v, site: names.get(v.siteId) ?? "", signedInAt: v.signedInAt.toISOString(), signedOutAt: v.signedOutAt?.toISOString() ?? null });
    return NextResponse.json({ from, to, onSite: present.map(out), log: rows.map(out) });
  });
}
