import { NextResponse } from "next/server";
import { expiringHrItems, requireHr } from "@/lib/server/hr";

export const dynamic = "force-dynamic";

/** Visas and employee documents expired or expiring within 30 days, for the Compliance page (HR access). */
export async function GET() {
  const auth = await requireHr();
  if ("error" in auth) return auth.error;
  return NextResponse.json({ items: await expiringHrItems(auth.companyId) });
}
