import { NextResponse } from "next/server";
import { jsonError, requireAdmin } from "@/lib/api";
import { scheduleFor } from "@/lib/server/schedule";

export async function GET(_req: Request, { params }: { params: { rosterId: string } }) {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  const s = await scheduleFor(auth.companyId, params.rosterId);
  return s ? NextResponse.json(s) : jsonError("not found", 404);
}
