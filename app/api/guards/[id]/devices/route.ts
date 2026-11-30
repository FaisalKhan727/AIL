import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { jsonError, requireAdmin } from "@/lib/api";
import { revokeGuardMobileAccess } from "@/lib/mobile/session";

export const dynamic = "force-dynamic";

// An employee's native-app sign-ins and push-registered devices.
export async function GET(_req: Request, { params }: { params: { id: string } }) {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  const guard = await prisma.guard.findFirst({ where: { id: params.id, companyId: auth.companyId }, select: { id: true } });
  if (!guard) return jsonError("not found", 404);
  const now = new Date();
  const [sessions, devices] = await Promise.all([
    prisma.mobileSession.findMany({
      where: { companyId: auth.companyId, guardId: guard.id, revokedAt: null, expiresAt: { gt: now } },
      select: { id: true, platform: true, deviceName: true, createdAt: true, lastUsedAt: true, expiresAt: true },
      orderBy: { lastUsedAt: "desc" },
    }),
    prisma.deviceToken.findMany({
      where: { companyId: auth.companyId, guardId: guard.id },
      select: { id: true, platform: true, appVersion: true, createdAt: true, lastSeenAt: true },
      orderBy: { lastSeenAt: "desc" },
    }),
  ]);
  return NextResponse.json({ sessions, devices });
}

// Sign the employee out of one native-app session (?session=<id>), or out of all of them and stop pushes.
export async function DELETE(req: Request, { params }: { params: { id: string } }) {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  const guard = await prisma.guard.findFirst({ where: { id: params.id, companyId: auth.companyId }, select: { id: true } });
  if (!guard) return jsonError("not found", 404);
  const sessionId = new URL(req.url).searchParams.get("session");
  if (sessionId) {
    const r = await prisma.mobileSession.updateMany({ where: { id: sessionId, guardId: guard.id, companyId: auth.companyId, revokedAt: null }, data: { revokedAt: new Date() } });
    if (!r.count) return jsonError("not found", 404);
    return NextResponse.json({ ok: true, revoked: r.count });
  }
  await revokeGuardMobileAccess(guard.id);
  return NextResponse.json({ ok: true });
}
