import { NextResponse } from "next/server";
import { normalisePhone } from "@/lib/phone";
import { enrolMandatory, installLibrary } from "@/lib/server/training";
import { prisma } from "@/lib/prisma";
import { jsonError, requireAdmin } from "@/lib/api";
import { employeeLimit } from "@/lib/server/subscription";
import { guardCreateSchema } from "@/lib/validators";
import { guardCompliance } from "@/lib/licences";
import { adoptLegacyLicence } from "@/lib/server/licences";
import { auditAdmin } from "@/lib/server/audit";

export async function GET(req: Request) {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  const { searchParams } = new URL(req.url);
  const q = searchParams.get("q")?.trim();
  const ci = (v: string) => ({ contains: v, mode: "insensitive" as const });
  const phone = q ? normalisePhone(q) : null;
  const words = q ? q.split(/\s+/) : [];
  const activeFilter = searchParams.get("active");

  const guards = await prisma.guard.findMany({
    where: {
      companyId: auth.companyId,
      ...(activeFilter === "true" ? { active: true } : activeFilter === "false" ? { active: false } : {}),
      ...(q
        ? {
            OR: [
              { firstName: ci(q) },
              { lastName: ci(q) },
              { phone: { contains: phone ?? q.replace(/\s+/g, "") } },
              { email: ci(q) },
              { licenceNumber: ci(q) },
              { payrollRef: ci(q) },
              // "Jane Citizen" matches first and last name together
              ...(words.length === 2 ? [{ AND: [{ firstName: ci(words[0]) }, { lastName: ci(words[1]) }] }] : []),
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
  if (data.active ?? true) {
    const over = await employeeLimit(auth.companyId);
    if (over) return over;
  }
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
        isSupervisor: data.isSupervisor,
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
    await auditAdmin(auth, "guard.created", { targetType: "GUARD", targetId: guard.id, summary: `Added employee ${guard.firstName} ${guard.lastName}` });
    return NextResponse.json(guard, { status: 201 });
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : "create failed";
    if (msg.includes("Unique")) return jsonError("phone already exists", 409);
    console.error("[guards]", e);
    return jsonError("The change couldn't be saved. Try again, and contact support if it keeps happening.", 500);
  }
}
