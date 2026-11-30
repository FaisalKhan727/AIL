import { NextResponse } from "next/server";
import { z } from "zod";
import bcrypt from "bcryptjs";
import { randomBytes } from "crypto";
import { prisma } from "@/lib/prisma";
import { jsonError, requireAdmin } from "@/lib/api";
import { auditAdmin } from "@/lib/server/audit";

const schema = z.object({ action: z.enum(["disable", "enable", "reset"]) });

// Disable, re-enable or reset a portal user's password. Each ends their sessions.
export async function PATCH(req: Request, { params }: { params: { id: string; userId: string } }) {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  const user = await prisma.subcontractorUser.findFirst({ where: { id: params.userId, subcontractorId: params.id, companyId: auth.companyId } });
  if (!user) return jsonError("not found", 404);
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return jsonError("validation", 400);
  const a = parsed.data.action;
  let password: string | undefined;
  if (a === "reset") password = randomBytes(9).toString("base64url");
  await prisma.subcontractorUser.update({
    where: { id: user.id },
    data: {
      tokenVersion: { increment: 1 },
      ...(a === "disable" ? { disabledAt: new Date() } : a === "enable" ? { disabledAt: null } : { passwordHash: await bcrypt.hash(password!, 10) }),
    },
  });
  await auditAdmin(auth, a === "disable" ? "portal.access_revoked" : a === "enable" ? "portal.access_restored" : "portal.password_reset", { targetType: "SUBCONTRACTOR_USER", targetId: user.id, summary: `${a === "disable" ? "Disabled" : a === "enable" ? "Re-enabled" : "Reset the password for"} subcontractor portal user ${user.name} (${user.email})` });
  return NextResponse.json({ ok: true, password });
}
