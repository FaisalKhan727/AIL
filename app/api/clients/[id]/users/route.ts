import { NextResponse } from "next/server";
import { z } from "zod";
import bcrypt from "bcryptjs";
import { randomBytes } from "crypto";
import { prisma } from "@/lib/prisma";
import { jsonError, requireAdmin } from "@/lib/api";
import { requireFeature } from "@/lib/server/subscription";
import { auditAdmin } from "@/lib/server/audit";

const select = { id: true, email: true, name: true, disabledAt: true, lastLoginAt: true, createdAt: true } as const;

/** Who at a client can sign in to the client portal. Owners and managers only. */
export async function GET(_req: Request, { params }: { params: { id: string } }) {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  const client = await prisma.client.findFirst({ where: { id: params.id, companyId: auth.companyId } });
  if (!client) return jsonError("not found", 404);
  return NextResponse.json(await prisma.clientUser.findMany({ where: { clientId: client.id, companyId: auth.companyId }, select, orderBy: { createdAt: "asc" } }));
}

const schema = z.object({ name: z.string().trim().min(1, "Enter a name.").max(80), email: z.string().trim().toLowerCase().email("Enter a valid email.") });

/** Give someone at the client portal access. Returns a one-time password to pass on. */
export async function POST(req: Request, { params }: { params: { id: string } }) {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  if (auth.role !== "OWNER" && auth.role !== "MANAGER") return jsonError("Only an owner or manager can do this.", 403);
  const gated = await requireFeature(auth.companyId, "clientPortal");
  if (gated) return gated;
  const client = await prisma.client.findFirst({ where: { id: params.id, companyId: auth.companyId } });
  if (!client) return jsonError("not found", 404);
  if (!client.active) return jsonError("This client is inactive. Make it active before giving portal access.", 409);
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return jsonError(parsed.error.issues[0]?.message || "validation", 400);
  const email = parsed.data.email;
  if (await prisma.adminUser.findUnique({ where: { email } }) || await prisma.subcontractorUser.findUnique({ where: { email } }) || await prisma.clientUser.findUnique({ where: { email } })) {
    return jsonError("That email already has a Vigilo sign-in.", 409);
  }
  const password = randomBytes(9).toString("base64url");
  const user = await prisma.clientUser.create({
    data: { companyId: auth.companyId, clientId: client.id, name: parsed.data.name, email, passwordHash: await bcrypt.hash(password, 10) },
    select,
  });
  await auditAdmin(auth, "portal.access_granted", { targetType: "CLIENT_USER", targetId: user.id, summary: `Gave ${user.name} (${user.email}) client portal access for ${client.name}`, meta: { clientId: client.id } });
  return NextResponse.json({ user, password }, { status: 201 });
}
