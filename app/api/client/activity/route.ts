import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireClient } from "@/lib/api";
import { addDayKey, dayParam, guarded, localMidnight, portalScope, todayKey } from "@/lib/server/client-portal";
import { portalAuthor, portalFieldOps } from "@/lib/server/field-ops/portal";

// Daily activity reports: occurrence book entries at the client's locations
// for a range of local days (default the last 7). Internal entries the office
// hid are left out; guard names follow the company's portal setting.
export async function GET(req: Request) {
  const auth = await requireClient();
  if ("error" in auth) return auth.error;
  return guarded(async () => {
    const on = await portalFieldOps(auth.companyId);
    if (!on.activityLog) return NextResponse.json({ error: "The activity log isn't shared in this portal." }, { status: 404 });
    const scope = await portalScope(auth);
    const q = new URL(req.url).searchParams;
    const today = todayKey(scope.tz);
    const to = dayParam(q.get("to"), today);
    const from = dayParam(q.get("from"), addDayKey(to, -6));
    const siteId = q.get("siteId");
    const ids = siteId ? scope.siteIds.filter((s) => s === siteId) : scope.siteIds;
    const rows = ids.length ? await prisma.occurrenceEntry.findMany({
      where: { companyId: auth.companyId, siteId: { in: ids }, clientVisible: true, occurredAt: { gte: localMidnight(from, scope.tz), lt: localMidnight(addDayKey(to, 1), scope.tz) } },
      select: { id: true, siteId: true, category: true, text: true, occurredAt: true, guardId: true, adminUserId: true, authorName: true, photo: { select: { mime: true } } },
      orderBy: { occurredAt: "desc" },
      take: 1000,
    }) : [];
    const names = new Map(scope.sites.map((s) => [s.id, s.name]));
    return NextResponse.json({
      from, to,
      entries: rows.map((r) => ({ id: r.id, site: names.get(r.siteId) ?? "", category: r.category, text: r.text, occurredAt: r.occurredAt.toISOString(), author: portalAuthor(r, scope.showNames), hasPhoto: Boolean(r.photo) })),
    });
  });
}
