import { NextResponse } from "next/server";
import { fieldAdmin } from "@/lib/server/field-ops/common";
import { safetyBoard } from "@/lib/server/field-ops/safety";

// Live safety board: open panic alerts, welfare checks due and overdue, and
// missed checks not yet followed up.
export async function GET() {
  const auth = await fieldAdmin("security");
  if ("error" in auth) return auth.error;
  return NextResponse.json(await safetyBoard(auth.companyId), { headers: { "cache-control": "no-store" } });
}
