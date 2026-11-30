import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireGuard } from "@/lib/api";
import { docCategoryLabel } from "@/lib/hr";

export const dynamic = "force-dynamic";

/** Documents the office shared with the signed-in employee. */
export async function GET() {
  const auth = await requireGuard();
  if ("error" in auth) return auth.error;
  const docs = await prisma.employeeDocument.findMany({
    where: { guardId: auth.guardId, companyId: auth.companyId, visibleToEmployee: true },
    select: { id: true, category: true, title: true, mime: true, size: true, expiryDate: true, requiresAcknowledgement: true, acknowledgedAt: true, acknowledgedName: true, createdAt: true },
    orderBy: { createdAt: "desc" },
  });
  return NextResponse.json({
    documents: docs.map((d) => ({ ...d, categoryLabel: docCategoryLabel(d.category), expiryDate: d.expiryDate?.toISOString().slice(0, 10) ?? null })),
  });
}
