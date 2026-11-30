import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireAdmin } from "@/lib/api";
import { REQUEST_STATUSES } from "@/lib/client-portal";

// Service requests clients raised in the client portal (admin view).
// ?status=NEW|ACKNOWLEDGED|DONE|DECLINED|open, ?clientId=...
export async function GET(req: Request) {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  const sp = new URL(req.url).searchParams;
  const status = sp.get("status");
  const clientId = sp.get("clientId");
  const where = {
    companyId: auth.companyId,
    ...(clientId ? { clientId } : {}),
    ...(status === "open" ? { status: { in: ["NEW", "ACKNOWLEDGED"] } } : status && (REQUEST_STATUSES as readonly string[]).includes(status) ? { status } : {}),
  };
  const [rows, counts] = await Promise.all([
    prisma.clientRequest.findMany({ where, include: { client: { select: { id: true, name: true } } }, orderBy: { createdAt: "desc" }, take: 300 }),
    prisma.clientRequest.groupBy({ by: ["status"], where: { companyId: auth.companyId }, _count: { _all: true } }),
  ]);
  const siteIds = Array.from(new Set(rows.map((r) => r.siteId).filter((s): s is string => Boolean(s))));
  const sites = new Map((await prisma.site.findMany({ where: { id: { in: siteIds }, companyId: auth.companyId }, select: { id: true, name: true } })).map((s) => [s.id, s.name]));
  return NextResponse.json({
    requests: rows.map((r) => ({ ...r, site: r.siteId ? sites.get(r.siteId) ?? null : null })),
    counts: Object.fromEntries(counts.map((c) => [c.status, c._count._all])),
  });
}
