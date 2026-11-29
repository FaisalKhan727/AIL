import { NextResponse } from "next/server";
import { z } from "zod";
import bcrypt from "bcryptjs";
import { prisma } from "@/lib/prisma";
import { forgetAdmin, jsonError, requireOwner } from "@/lib/api";

const schema = z.object({
  role: z.enum(["OWNER", "MANAGER"]).optional(),
  disabled: z.boolean().optional(),
  password: z.string().min(10, "Use at least 10 characters").max(200).optional(),
});

/**
 * Owners manage other admins: change role, disable or re-enable, reset the
 * password. Each change ends that admin's existing sessions. The company
 * always keeps at least one active owner.
 */
export async function PATCH(req: Request, { params }: { params: { id: string } }) {
  const auth = await requireOwner();
  if ("error" in auth) return auth.error;
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return jsonError(parsed.error.issues[0]?.message || "validation", 400);
  const d = parsed.data;
  const target = await prisma.adminUser.findFirst({ where: { id: params.id, companyId: auth.companyId } });
  if (!target) return jsonError("not found", 404);
  if (target.id === auth.userId && (d.disabled || d.role === "MANAGER")) return jsonError("You can't disable yourself or remove your own owner role. Ask another owner.", 400);
  const losingOwner = target.role === "OWNER" && !target.disabledAt && (d.disabled === true || d.role === "MANAGER");
  if (losingOwner) {
    const owners = await prisma.adminUser.count({ where: { companyId: auth.companyId, role: "OWNER", disabledAt: null } });
    if (owners <= 1) return jsonError("The company needs at least one active owner.", 400);
  }
  const row = await prisma.adminUser.update({
    where: { id: target.id },
    data: {
      ...(d.role ? { role: d.role } : {}),
      ...(d.disabled !== undefined ? { disabledAt: d.disabled ? new Date() : null } : {}),
      ...(d.password ? { passwordHash: await bcrypt.hash(d.password, 10) } : {}),
      tokenVersion: { increment: 1 },
    },
    select: { id: true, email: true, name: true, role: true, createdAt: true, disabledAt: true },
  });
  forgetAdmin(row.id);
  return NextResponse.json(row);
}
