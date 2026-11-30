import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireGuard } from "@/lib/api";
import { mobileGuard } from "@/lib/mobile/http";

export const dynamic = "force-dynamic";

// Who this token belongs to. For the full home screen (next shifts, compliance) use GET /api/m/me.
export async function GET() {
  const auth = await requireGuard();
  if ("error" in auth) return auth.error;
  const session = auth.mobileSessionId
    ? await prisma.mobileSession.findUnique({ where: { id: auth.mobileSessionId }, select: { id: true, platform: true, deviceName: true, createdAt: true, expiresAt: true } })
    : null;
  return NextResponse.json({ ...(await mobileGuard(auth.guardId)), session });
}
