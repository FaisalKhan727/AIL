import { NextResponse } from "next/server";
import { jsonError, requireGuard } from "@/lib/api";
import { availabilitySchema, getAvailability, saveAvailability } from "@/lib/server/availability";

// My weekly availability and one-off unavailable dates.
export async function GET() {
  const auth = await requireGuard();
  if ("error" in auth) return auth.error;
  return NextResponse.json(await getAvailability(auth.companyId, auth.guardId));
}

export async function PUT(req: Request) {
  const auth = await requireGuard();
  if ("error" in auth) return auth.error;
  const parsed = availabilitySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return jsonError(parsed.error.issues[0]?.message ?? "Check your availability and try again.", 400);
  return NextResponse.json(await saveAvailability(auth.companyId, auth.guardId, parsed.data));
}
