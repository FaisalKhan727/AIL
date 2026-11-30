import { NextResponse } from "next/server";
import { requireAdmin } from "@/lib/api";
import { overview } from "@/lib/server/overview";
import { withLogging } from "@/lib/log";

async function get(_req: Request) {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  return NextResponse.json(await overview(auth.companyId));
}

// Request id on the response and in the logs; unexpected errors logged and reported (lib/log.ts).
export const GET = withLogging("/api/overview", get);
