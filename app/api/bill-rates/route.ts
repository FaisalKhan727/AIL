import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { jsonError, requireAdmin } from "@/lib/api";
import { rateSelect } from "@/lib/server/invoices";

// What each location charges its client per guard-hour (ex GST): a base
// rate and optional Saturday, Sunday, public holiday and night rates.

export async function GET() {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  const sites = await prisma.site.findMany({
    where: { companyId: auth.companyId },
    select: { id: true, name: true, active: true, clientId: true, client: { select: { name: true } }, ...rateSelect },
    orderBy: [{ active: "desc" }, { name: "asc" }],
  });
  const n = (v: unknown) => (v === null || v === undefined ? null : Number(v));
  return NextResponse.json(sites.map((s) => ({
    id: s.id, name: s.name, active: s.active, clientId: s.clientId, clientName: s.client?.name ?? null,
    billRate: n(s.billRate), billRateSat: n(s.billRateSat), billRateSun: n(s.billRateSun), billRatePh: n(s.billRatePh), billRateNight: n(s.billRateNight),
  })));
}

const rate = z.number().finite().min(0).max(10_000).nullable();
const schema = z.object({
  sites: z.array(z.object({
    id: z.string().min(1),
    billRate: rate.optional(),
    billRateSat: rate.optional(),
    billRateSun: rate.optional(),
    billRatePh: rate.optional(),
    billRateNight: rate.optional(),
  })).min(1).max(500),
});

export async function PUT(req: Request) {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return jsonError(parsed.error.issues[0]?.message || "validation", 400);
  const ids = parsed.data.sites.map((s) => s.id);
  const owned = await prisma.site.count({ where: { companyId: auth.companyId, id: { in: ids } } });
  if (owned !== new Set(ids).size) return jsonError("Some of those locations don't belong to this company.", 400);
  await prisma.$transaction(parsed.data.sites.map(({ id, ...rates }) => prisma.site.updateMany({ where: { id, companyId: auth.companyId }, data: rates })));
  return NextResponse.json({ ok: true, updated: ids.length });
}
