import { NextResponse } from "next/server";
import { z } from "zod";
import bcrypt from "bcryptjs";
import { randomBytes } from "crypto";
import { prisma } from "@/lib/prisma";
import { jsonError, requireAdmin } from "@/lib/api";
import { auditAdmin } from "@/lib/server/audit";

const schema = z.object({ action: z.enum(["disable", "enable", "reset"]) });

// Disable, re-enable or reset a client portal user's password. Each ends their sessions.
export async function PATCH(req: Request, { params }: { params: { id: string; userId: string } }) {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  if (auth.role !== "OWNER" && auth.role !== "MANAGER") return jsonError("Only an owner or manager can do this.", 403);
  const user = await prisma.clientUser.findFirst({ where: { id: params.userId, clientId: params.id, companyId: auth.companyId } });
  if (!user) return jsonError("not found", 404);
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return jsonError("validation", 400);
  const a = parsed.data.action;
  let password: string | undefined;
  if (a === "reset") password = randomBytes(9).toString("base64url");
  await prisma.clientUser.update({
    where: { id: user.id },
    data: {
      tokenVersion: { increment: 1 },
      ...(a === "disable" ? { disabledAt: new Date() } : a === "enable" ? { disabledAt: null } : { passwordHash: await bcrypt.hash(password!, 10) }),
    },
  });
  await auditAdmin(auth, a === "disable" ? "portal.access_revoked" : a === "enable" ? "portal.access_restored" : "portal.password_reset", { targetType: "CLIENT_USER", targetId: user.id, summary: `${a === "disable" ? "Disabled" : a === "enable" ? "Re-enabled" : "Reset the password for"} client portal user ${user.name} (${user.email})` });
  return NextResponse.json({ ok: true, password });
}
