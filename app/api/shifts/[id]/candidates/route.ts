import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { jsonError, requireAdmin } from "@/lib/api";
import { shiftCandidates } from "@/lib/server/self-service";

// Who could work this shift, best first: fewest warnings, then fewest hours
// that week, then most shifts at this site in the last 60 days. People with a
// blocking conflict are listed separately with the reason.
export async function GET(_req: Request, { params }: { params: { id: string } }) {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  const shift = await prisma.shift.findFirst({
    where: { id: params.id, roster: { companyId: auth.companyId } },
    select: { id: true, siteId: true, startAt: true, endAt: true, breakMins: true, guardId: true },
  });
  if (!shift) return jsonError("not found", 404);
  const { eligible, ineligible } = await shiftCandidates(auth.companyId, shift, { exclude: shift.guardId ? [shift.guardId] : [] });
  return NextResponse.json({
    candidates: eligible.map(({ phone: _phone, ...c }) => c),
    ineligible,
  });
}
