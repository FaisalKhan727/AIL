import { withApiKey } from "@/lib/server/api-v1";
import { listShifts } from "@/lib/server/api-v1-reads";
import { createShift } from "@/lib/server/api-v1-shifts";

export const dynamic = "force-dynamic";

export function GET(req: Request) {
  return withApiKey(req, "shifts:read", listShifts);
}

export function POST(req: Request) {
  return withApiKey(req, "shifts:write", (ctx) => createShift(ctx, req));
}
