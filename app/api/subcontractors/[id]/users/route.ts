import { NextResponse } from "next/server";
import { z } from "zod";
import bcrypt from "bcryptjs";
import { randomBytes } from "crypto";
import { prisma } from "@/lib/prisma";
import { jsonError, requireAdmin } from "@/lib/api";
import { auditAdmin } from "@/lib/server/audit";

const select = { id: true, email: true, name: true, disabledAt: true, lastLoginAt: true, createdAt: true } as const;

export async function GET(_req: Request, { params }: { params: { id: string } }) {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  const sub = await prisma.subcontractor.findFirst({ where: { id: params.id, companyId: auth.companyId } });
  if (!sub) return jsonError("not found", 404);
  return NextResponse.json(await prisma.subcontractorUser.findMany({ where: { subcontractorId: sub.id }, select, orderBy: { createdAt: "asc" } }));
}

const schema = z.object({ name: z.string().trim().min(1).max(80), email: z.string().trim().toLowerCase().email() });

/** Give someone at the subcontractor portal access. Returns a one-time password to pass on. */
export async function POST(req: Request, { params }: { params: { id: string } }) {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  const sub = await prisma.subcontractor.findFirst({ where: { id: params.id, companyId: auth.companyId } });
  if (!sub) return jsonError("not found", 404);
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return jsonError(parsed.error.issues[0]?.message || "validation", 400);
  if (await prisma.adminUser.findUnique({ where: { email: parsed.data.email } }) || await prisma.subcontractorUser.findUnique({ where: { email: parsed.data.email } }) || await prisma.clientUser.findUnique({ where: { email: parsed.data.email } })) {
    return jsonError("That email already has a Vigilo sign-in.", 409);
  }
  const password = randomBytes(9).toString("base64url");
  const user = await prisma.subcontractorUser.create({
    data: { companyId: auth.companyId, subcontractorId: sub.id, name: parsed.data.name, email: parsed.data.email, passwordHash: await bcrypt.hash(password, 10) },
    select,
  });
  await auditAdmin(auth, "portal.access_granted", { targetType: "SUBCONTRACTOR_USER", targetId: user.id, summary: `Gave ${user.name} (${user.email}) subcontractor portal access for ${sub.name}`, meta: { subcontractorId: sub.id } });
  return NextResponse.json({ user, password }, { status: 201 });
}
