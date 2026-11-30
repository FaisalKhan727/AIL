import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { jsonError } from "@/lib/api";
import { auditAdmin, companySite, fieldAdmin } from "@/lib/server/field-ops/common";
import { assetSchema, assetsAt } from "@/lib/server/field-ops/registers";

/**
 * Key and asset register: every item (optionally at one location) with who
 * has it, plus recent loans for the history view.
 */
export async function GET(req: Request) {
  const auth = await fieldAdmin("security");
  if ("error" in auth) return auth.error;
  const siteId = new URL(req.url).searchParams.get("siteId");
  const [assets, loans, sites] = await Promise.all([
    assetsAt(auth.companyId, siteId ? [siteId] : null),
    prisma.assetLoan.findMany({ where: { companyId: auth.companyId, ...(siteId ? { siteId } : {}), issuedAt: { gte: new Date(Date.now() - 30 * 86_400_000) } }, include: { asset: { select: { label: true, kind: true } } }, orderBy: { issuedAt: "desc" }, take: 500 }),
    prisma.site.findMany({ where: { companyId: auth.companyId }, select: { id: true, name: true } }),
  ]);
  const names = new Map(sites.map((s) => [s.id, s.name]));
  return NextResponse.json({
    assets: assets.map((a) => ({ ...a, siteName: names.get(a.siteId) ?? "" })),
    loans: loans.map((l) => ({ id: l.id, assetId: l.assetId, label: l.asset.label, kind: l.asset.kind, siteName: names.get(l.siteId) ?? "", issuedTo: l.issuedTo, issuedToCompany: l.issuedToCompany, issuedAt: l.issuedAt.toISOString(), issuedBy: l.issuedBy, dueBackAt: l.dueBackAt?.toISOString() ?? null, returnedAt: l.returnedAt?.toISOString() ?? null, returnedBy: l.returnedBy })),
  });
}

export async function POST(req: Request) {
  const auth = await fieldAdmin("security");
  if ("error" in auth) return auth.error;
  const parsed = assetSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return jsonError(parsed.error.issues[0]?.message || "That item couldn't be read.", 400);
  if (!(await companySite(auth.companyId, parsed.data.siteId))) return jsonError("Location not found", 404);
  const a = await prisma.siteAsset.create({ data: { companyId: auth.companyId, ...parsed.data, active: parsed.data.active ?? true } });
  await auditAdmin(auth, "asset.created", `${auth.name} added ${a.label} to the key register`, { type: "asset", id: a.id });
  return NextResponse.json({ id: a.id }, { status: 201 });
}
