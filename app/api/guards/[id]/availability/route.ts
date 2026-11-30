import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { jsonError, requireAdmin } from "@/lib/api";
import { availabilitySchema, getAvailability, saveAvailability } from "@/lib/server/availability";

async function guardInCompany(id: string, companyId: string) {
  return prisma.guard.findFirst({ where: { id, companyId }, select: { id: true } });
}

// An employee's availability, as they see it in the staff app.
export async function GET(_req: Request, { params }: { params: { id: string } }) {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  if (!(await guardInCompany(params.id, auth.companyId))) return jsonError("not found", 404);
  return NextResponse.json(await getAvailability(auth.companyId, params.id));
}

export async function PUT(req: Request, { params }: { params: { id: string } }) {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  if (!(await guardInCompany(params.id, auth.companyId))) return jsonError("not found", 404);
  const parsed = availabilitySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return jsonError(parsed.error.issues[0]?.message ?? "Check the availability and try again.", 400);
  return NextResponse.json(await saveAvailability(auth.companyId, params.id, parsed.data));
}
