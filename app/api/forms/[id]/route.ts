import { NextResponse } from "next/server";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { jsonError } from "@/lib/api";
import { auditAdmin, fieldAdmin } from "@/lib/server/field-ops/common";
import { templateSchema } from "@/lib/server/field-ops/forms";

/**
 * Change a form. A change to the fields bumps the version; submissions keep
 * the fields they were filled in with. Forms with submissions are retired
 * (active: false) rather than deleted.
 */
export async function PATCH(req: Request, { params }: { params: { id: string } }) {
  const auth = await fieldAdmin("customForms");
  if ("error" in auth) return auth.error;
  const parsed = templateSchema.partial().safeParse(await req.json().catch(() => null));
  if (!parsed.success) return jsonError(parsed.error.issues[0]?.message || "That change couldn't be read.", 400);
  const d = parsed.data;
  const t = await prisma.formTemplate.findFirst({ where: { id: params.id, companyId: auth.companyId } });
  if (!t) return jsonError("Form not found", 404);
  if (d.siteIds?.length && (await prisma.site.count({ where: { companyId: auth.companyId, id: { in: d.siteIds } } })) !== new Set(d.siteIds).size) return jsonError("Location not found", 404);
  const fieldsChanged = d.fields !== undefined && JSON.stringify(d.fields) !== JSON.stringify(t.fields);
  await prisma.formTemplate.update({
    where: { id: t.id },
    data: {
      ...d,
      ...(d.siteIds ? { siteIds: [...new Set(d.siteIds)] } : {}),
      fields: d.fields ? (d.fields as unknown as Prisma.InputJsonValue) : undefined,
      ...(fieldsChanged ? { version: { increment: 1 } } : {}),
    },
  });
  await auditAdmin(auth, "form.updated", `${auth.name} updated the form "${d.name ?? t.name}"`, { type: "form", id: t.id });
  return NextResponse.json({ ok: true });
}

export async function DELETE(_req: Request, { params }: { params: { id: string } }) {
  const auth = await fieldAdmin("customForms");
  if ("error" in auth) return auth.error;
  const t = await prisma.formTemplate.findFirst({ where: { id: params.id, companyId: auth.companyId } });
  if (!t) return jsonError("Form not found", 404);
  if (await prisma.formSubmission.count({ where: { companyId: auth.companyId, templateId: t.id } })) return jsonError("This form has submissions. Switch it off instead, so they stay readable.", 409);
  await prisma.formTemplate.delete({ where: { id: t.id } });
  await auditAdmin(auth, "form.deleted", `${auth.name} deleted the form "${t.name}"`, { type: "form", id: t.id });
  return NextResponse.json({ ok: true });
}
