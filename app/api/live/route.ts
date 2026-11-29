import { NextResponse } from "next/server";
import { requireAdmin } from "@/lib/api";
import { livePicture } from "@/lib/server/live";

export async function GET() {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  return NextResponse.json(await livePicture(auth.companyId));
}
