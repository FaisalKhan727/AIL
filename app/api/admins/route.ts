import { NextResponse } from "next/server";
import { z } from "zod";
import bcrypt from "bcryptjs";
import { prisma } from "@/lib/prisma";
import { jsonError, requireAdmin } from "@/lib/api";
import { auditAdmin } from "@/lib/server/audit";
import { log } from "@/lib/log";

export async function GET() {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  const admins = await prisma.adminUser.findMany({
    where: { companyId: auth.companyId },
    select: { id: true, email: true, name: true, role: true, createdAt: true, disabledAt: true },
    orderBy: { createdAt: "asc" },
  });
  const mfa = new Set((await prisma.mfaFactor.findMany({ where: { companyId: auth.companyId, userType: "ADMIN", enabledAt: { not: null } }, select: { userId: true } })).map((f) => f.userId));
  return NextResponse.json(admins.map((a) => ({ ...a, mfaEnabled: mfa.has(a.id) })));
}

const createSchema = z.object({
  email: z.string().email(),
  name: z.string().min(1),
  password: z.string().min(10, "Use at least 10 characters"),
  role: z.enum(["OWNER", "MANAGER"]).default("MANAGER"),
});

export async function POST(req: Request) {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  if (auth.role !== "OWNER") return jsonError("OWNER role required", 403);

  const body = await req.json().catch(() => null);
  const parsed = createSchema.safeParse(body);
  if (!parsed.success) return jsonError(parsed.error.issues[0]?.message || "validation", 400);
  const { email, name, password, role: newRole } = parsed.data;
  if (await prisma.subcontractorUser.findUnique({ where: { email: email.toLowerCase() } }) || await prisma.clientUser.findUnique({ where: { email: email.toLowerCase() } })) {
    return jsonError("That email already has a portal sign-in. Use a different email.", 409);
  }
  try {
    const created = await prisma.adminUser.create({
      data: {
        email: email.toLowerCase(),
        name,
        passwordHash: await bcrypt.hash(password, 10),
        role: newRole,
        companyId: auth.companyId,
      },
      select: { id: true, email: true, name: true, role: true, createdAt: true },
    });
    await auditAdmin(auth, "admin.created", { targetType: "ADMIN", targetId: created.id, summary: `Added ${created.name} (${created.email}) as ${created.role === "OWNER" ? "an owner" : "a manager"}`, meta: { role: created.role } });
    return NextResponse.json(created, { status: 201 });
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : "create failed";
    if (msg.includes("Unique")) return jsonError("An admin with that email already exists.", 409);
    log.error("admins.create_failed", { err: e });
    return jsonError("The admin couldn't be created.", 500);
  }
}
