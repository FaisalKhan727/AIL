import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { jsonError, requireGuard } from "@/lib/api";
import { shiftCandidates } from "@/lib/server/self-service";

// Colleagues who could take one of my shifts (no blocking conflicts). Only
// names are shared: their hours and warnings are for managers.
export async function GET(req: Request) {
  const auth = await requireGuard();
  if ("error" in auth) return auth.error;
  const shiftId = new URL(req.url).searchParams.get("shiftId") ?? "";
  const shift = await prisma.shift.findFirst({
    where: { id: shiftId, roster: { companyId: auth.companyId }, guardId: auth.guardId, startAt: { gt: new Date() } },
    select: { id: true, siteId: true, startAt: true, endAt: true, breakMins: true },
  });
  if (!shift) return jsonError("Shift not found", 404);
  const { eligible } = await shiftCandidates(auth.companyId, shift, { exclude: [auth.guardId] });
  return NextResponse.json({ colleagues: eligible.map((c) => ({ guardId: c.guardId, name: c.name })) });
}
