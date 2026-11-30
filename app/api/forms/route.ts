import { NextResponse } from "next/server";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { jsonError } from "@/lib/api";
import { auditAdmin, fieldAdmin } from "@/lib/server/field-ops/common";
import { templateSchema } from "@/lib/server/field-ops/forms";
import { STARTER_FORMS, parseFields } from "@/lib/field-ops/forms";

/** The company's forms with how many submissions each has. */
export async function GET() {
  const auth = await fieldAdmin("customForms");
  if ("error" in auth) return auth.error;
  const [rows, counts, sites] = await Promise.all([
    prisma.formTemplate.findMany({ where: { companyId: auth.companyId }, orderBy: [{ active: "desc" }, { name: "asc" }] }),
    prisma.formSubmission.groupBy({ by: ["templateId"], where: { companyId: auth.companyId }, _count: { _all: true } }),
    prisma.site.findMany({ where: { companyId: auth.companyId, active: true }, select: { id: true, name: true }, orderBy: { name: "asc" } }),
  ]);
  const n = new Map(counts.map((c) => [c.templateId, c._count._all]));
  return NextResponse.json({
    sites,
    starters: STARTER_FORMS,
    forms: rows.map((t) => ({ id: t.id, name: t.name, description: t.description, fields: parseFields(t.fields), siteIds: t.siteIds, active: t.active, notifyOnSubmit: t.notifyOnSubmit, attachToReport: t.attachToReport, version: t.version, updatedAt: t.updatedAt.toISOString(), submissions: n.get(t.id) ?? 0 })),
  });
}

export async function POST(req: Request) {
  const auth = await fieldAdmin("customForms");
  if ("error" in auth) return auth.error;
  const parsed = templateSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return jsonError(parsed.error.issues[0]?.message || "That form couldn't be read.", 400);
  const d = parsed.data;
  if (d.siteIds.length && (await prisma.site.count({ where: { companyId: auth.companyId, id: { in: d.siteIds } } })) !== new Set(d.siteIds).size) return jsonError("Location not found", 404);
  const t = await prisma.formTemplate.create({ data: { companyId: auth.companyId, ...d, siteIds: [...new Set(d.siteIds)], fields: d.fields as unknown as Prisma.InputJsonValue } });
  await auditAdmin(auth, "form.created", `${auth.name} created the form "${t.name}"`, { type: "form", id: t.id });
  return NextResponse.json({ id: t.id }, { status: 201 });
}
