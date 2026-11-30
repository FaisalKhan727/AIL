import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { jsonError } from "@/lib/api";
import { auditGuard, fieldGuard, guardSite } from "@/lib/server/field-ops/common";
import { serialiseVisitor, signInVisitor, visitorInSchema, visitorSelect } from "@/lib/server/field-ops/registers";
import { onSite } from "@/lib/field-ops/registers";

// Visitor register at one location: who is on site now (the roll-call list)
// and today's sign-outs.
export async function GET(req: Request) {
  const g = await fieldGuard("security");
  if ("error" in g) return g.error;
  const siteId = new URL(req.url).searchParams.get("siteId") ?? "";
  const site = await guardSite(g, siteId);
  if ("error" in site) return site.error;
  const now = new Date();
  const rows = await prisma.visitorLog.findMany({
    where: { companyId: g.companyId, siteId, OR: [{ signedOutAt: null }, { signedOutAt: { gte: new Date(now.getTime() - 16 * 3_600_000) } }] },
    select: visitorSelect,
    orderBy: { signedInAt: "desc" },
    take: 300,
  });
  const present = onSite(rows, now);
  return NextResponse.json({
    site: { id: site.id, name: site.name },
    onSite: present.map(serialiseVisitor),
    left: rows.filter((r) => r.signedOutAt).map(serialiseVisitor),
  });
}

export async function POST(req: Request) {
  const g = await fieldGuard("security");
  if ("error" in g) return g.error;
  const parsed = visitorInSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return jsonError(parsed.error.issues[0]?.message || "That sign-in couldn't be read.", 400);
  const site = await guardSite(g, parsed.data.siteId);
  if ("error" in site) return site.error;
  const r = await signInVisitor(g.companyId, { name: g.name, guardId: g.guardId }, parsed.data);
  if (!r.ok) return jsonError(r.message, r.status);
  if (!r.duplicate) await auditGuard(g, "visitor.signed_in", `${g.name} signed in ${parsed.data.name} at ${site.name}`, { type: "visitor", id: r.id });
  return NextResponse.json(r, { status: r.duplicate ? 200 : 201 });
}
