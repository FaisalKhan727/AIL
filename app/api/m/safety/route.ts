import { NextResponse } from "next/server";
import { requireGuard } from "@/lib/api";
import { guardSafety } from "@/lib/server/field-ops/safety";

// The staff app's safety state: the welfare check due on the current shift
// and any open panic alert. Polled by the app shell.
export async function GET() {
  const auth = await requireGuard();
  if ("error" in auth) return auth.error;
  return NextResponse.json(await guardSafety(auth.companyId, auth.guardId), { headers: { "cache-control": "no-store" } });
}
