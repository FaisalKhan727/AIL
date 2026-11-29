import { NextResponse } from "next/server";
import { enrolMandatory, installLibrary } from "@/lib/server/training";
import { prisma } from "@/lib/prisma";
import { jsonError, requireAdmin } from "@/lib/api";
import { guardCreateSchema } from "@/lib/validators";
import { guardCompliance } from "@/lib/licences";
import { adoptLegacyLicence } from "@/lib/server/licences";

export async function GET(req: Request) {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  const { searchParams } = new URL(req.url);
  const q = searchParams.get("q")?.trim().toLowerCase();
  const activeFilter = searchParams.get("active");

  const guards = await prisma.guard.findMany({
    where: {
      companyId: auth.companyId,
      ...(activeFilter === "true" ? { active: true } : activeFilter === "false" ? { active: false } : {}),
      ...(q
        ? {
            OR: [
              { firstName: { contains: q } },
              { lastName: { contains: q } },
              { phone: { contains: q } },
              { email: { contains: q } },
              { licenceNumber: { contains: q } },
            ],
          }
        : {}),
    },
    orderBy: [{ active: "desc" }, { lastName: "asc" }],
    // Just enough for the roster to check eligibility on a given shift date.
    include: { licences: { select: { type: true, expiryDate: true, verification: true } } },
  });
  const now = new Date();
  return NextResponse.json(guards.map((g) => ({ ...g, compliance: guardCompliance(g.licences, now) })));
}

export async function POST(req: Request) {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  const body = await req.json().catch(() => null);
  const parsed = guardCreateSchema.safeParse(body);
  if (!parsed.success) return jsonError("validation", 400, parsed.error.flatten());
  const data = parsed.data;
  try {
    const guard = await prisma.guard.create({
      data: {
        firstName: data.firstName,
        lastName: data.lastName,
        phone: data.phone,
        email: data.email,
        licenceNumber: data.licenceNumber,
        licenceExpiry: data.licenceExpiry ? new Date(data.licenceExpiry) : null,
        payRate: data.payRate?.toString(),
        employmentType: data.employmentType,
        permanentNight: data.permanentNight,
        allowances: data.allowances,
        payrollRef: data.payrollRef,
        notes: data.notes,
        active: data.active ?? true,
        companyId: auth.companyId,
      },
    });
    await adoptLegacyLicence(auth.companyId, guard.id, data.licenceNumber, guard.licenceExpiry, auth.session.user.name || "Admin");
    // New staff get the mandatory training straight away.
    await installLibrary(auth.companyId);
    await enrolMandatory(auth.companyId, { guardIds: [guard.id] });
    return NextResponse.json(guard, { status: 201 });
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : "create failed";
    if (msg.includes("Unique")) return jsonError("phone already exists", 409);
    return jsonError(msg, 500);
  }
}
