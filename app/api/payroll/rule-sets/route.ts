import { NextResponse } from "next/server";
import { z } from "zod";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { jsonError, requireAdmin, requireOwner } from "@/lib/api";
import { normaliseRules } from "@/lib/payroll";
import { versionOn } from "@/lib/payroll-versions";
import { ruleVersions } from "@/lib/server/rule-sets";
import { actorName } from "@/lib/server/crud";

// All versions of the pay rules, newest effective date first, with which one is in force today.
export async function GET() {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  const versions = await ruleVersions(auth.companyId);
  const current = versionOn(versions, new Date().toISOString().slice(0, 10));
  const rows = await prisma.payRuleSet.findMany({ where: { companyId: auth.companyId }, orderBy: [{ effectiveFrom: "desc" }, { createdAt: "desc" }] });
  const owners = await prisma.adminUser.count({ where: { companyId: auth.companyId, role: "OWNER", disabledAt: null } });
  return NextResponse.json({
    currentId: current?.id ?? null,
    owners,
    versions: rows.map((r) => ({ ...r, effectiveFrom: r.effectiveFrom.toISOString().slice(0, 10), rules: normaliseRules(r.rules) })),
  });
}

const schema = z.object({
  name: z.string().trim().min(2).max(80),
  effectiveFrom: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  source: z.string().trim().max(200).optional(),
  notes: z.string().trim().max(1000).optional(),
  copyFrom: z.string().optional(),
});

/** Start a draft version (a copy of an existing one) for review and approval. */
export async function POST(req: Request) {
  const auth = await requireOwner();
  if ("error" in auth) return auth.error;
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return jsonError(parsed.error.issues[0]?.message || "validation", 400);
  const d = parsed.data;
  const versions = await ruleVersions(auth.companyId);
  const base = (d.copyFrom && versions.find((v) => v.id === d.copyFrom)) || versionOn(versions, d.effectiveFrom) || versions[0];
  const row = await prisma.payRuleSet.create({
    data: { companyId: auth.companyId, name: d.name, effectiveFrom: new Date(`${d.effectiveFrom}T00:00:00Z`), source: d.source || null, notes: d.notes || null, rules: base.rules as unknown as Prisma.InputJsonValue, createdBy: actorName(auth) },
  });
  return NextResponse.json({ id: row.id }, { status: 201 });
}
