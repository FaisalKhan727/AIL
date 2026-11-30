import { NextResponse } from "next/server";
import { requireAdmin } from "@/lib/api";
import { liveMap } from "@/lib/server/live-map";

export async function GET() {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  return NextResponse.json(await liveMap(auth.companyId));
}
