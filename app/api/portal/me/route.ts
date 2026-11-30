import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireSubcontractor } from "@/lib/api";

export async function GET() {
  const auth = await requireSubcontractor();
  if ("error" in auth) return auth.error;
  const [sub, name] = await Promise.all([
    prisma.subcontractor.findUnique({ where: { id: auth.subcontractorId }, select: { name: true } }),
    prisma.setting.findUnique({ where: { companyId_key: { companyId: auth.companyId, key: "company_name" } } }),
  ]);
  return NextResponse.json({ name: auth.name, subcontractor: sub?.name ?? "", client: name?.value || process.env.COMPANY_NAME || "Vigilo" });
}
