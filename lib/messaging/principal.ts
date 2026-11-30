import { NextResponse } from "next/server";
import { headers } from "next/headers";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { requireAdmin, requireGuard } from "@/lib/api";
import { memberKey, type MemberType } from "@/lib/messaging/rules";

/** Whoever is calling a messaging endpoint: an admin (console) or a guard (web staff app or native app). */
export interface Principal {
  type: MemberType;
  id: string;
  companyId: string;
  key: string;
  name: string;
  mobileSessionId?: string;
}

const unauthorized = () => ({ error: NextResponse.json({ error: "unauthorized" }, { status: 401 }) });

/**
 * Messaging endpoints accept an admin's console session, a guard's /m
 * session or a native app's bearer token. Guards go through requireGuard
 * (active guard, bearer session checks); admins through requireAdmin
 * (disabled, password reset and session age checks).
 */
export async function requireParticipant(): Promise<{ error: NextResponse } | Principal> {
  const hasBearer = Boolean(headers().get("authorization"));
  const session = hasBearer ? null : await getServerSession(authOptions);
  if (hasBearer || session?.user?.role === "GUARD") {
    const g = await requireGuard();
    if ("error" in g) return g;
    const row = await prisma.guard.findUnique({ where: { id: g.guardId }, select: { firstName: true, lastName: true } });
    if (!row) return unauthorized();
    return { type: "GUARD", id: g.guardId, companyId: g.companyId, key: memberKey({ type: "GUARD", id: g.guardId }), name: `${row.firstName} ${row.lastName}`, mobileSessionId: g.mobileSessionId };
  }
  if (!session?.user?.id) return unauthorized();
  const a = await requireAdmin();
  if ("error" in a) return a;
  return { type: "ADMIN", id: a.userId, companyId: a.companyId, key: memberKey({ type: "ADMIN", id: a.userId }), name: a.session.user?.name || "Office" };
}
