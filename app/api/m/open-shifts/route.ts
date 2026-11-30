import { NextResponse } from "next/server";
import { requireGuard } from "@/lib/api";
import { openShiftApprovalOn, openShiftsForGuard } from "@/lib/server/self-service";

// Open shifts in the next 14 days this employee could take.
export async function GET() {
  const auth = await requireGuard();
  if ("error" in auth) return auth.error;
  const [shifts, approval] = await Promise.all([openShiftsForGuard(auth.companyId, auth.guardId), openShiftApprovalOn(auth.companyId)]);
  return NextResponse.json({ shifts, needsApproval: approval });
}
