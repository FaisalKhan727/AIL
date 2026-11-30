import { NextResponse } from "next/server";
import { jsonError, requireAdmin } from "@/lib/api";
import { scheduleFor } from "@/lib/server/schedule";
import { withLogging } from "@/lib/log";

async function get(_req: Request, { params }: { params: { rosterId: string } }) {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  const s = await scheduleFor(auth.companyId, params.rosterId);
  return s ? NextResponse.json(s) : jsonError("not found", 404);
}

// Request id on the response and in the logs; unexpected errors logged and reported (lib/log.ts).
export const GET = withLogging("/api/schedule/[rosterId]", get);
