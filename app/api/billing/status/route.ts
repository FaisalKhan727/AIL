import { NextResponse } from "next/server";
import { requireAdmin } from "@/lib/api";
import { entitlements } from "@/lib/server/subscription";

// Subscription state for the console's banner (any admin).
export async function GET() {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  const e = await entitlements(auth.companyId);
  return NextResponse.json({
    mode: e.mode, status: e.status, plan: e.plan.name, readOnly: e.readOnly, inGrace: e.inGrace,
    trialDaysLeft: e.trialDaysLeft, readOnlyAt: e.readOnlyAt, isOwner: auth.role === "OWNER",
  });
}
