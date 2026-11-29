import { NextResponse } from "next/server";
import { requireAdmin } from "@/lib/api";
import { overview } from "@/lib/server/overview";

export async function GET() {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  return NextResponse.json(await overview(auth.companyId));
}
