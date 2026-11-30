import { NextResponse } from "next/server";
import { requireAdmin } from "@/lib/api";
import { livePicture } from "@/lib/server/live";
import { withLogging } from "@/lib/log";

async function get(_req: Request) {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  return NextResponse.json(await livePicture(auth.companyId));
}

// Request id on the response and in the logs; unexpected errors logged and reported (lib/log.ts).
export const GET = withLogging("/api/live", get);
