import { withApiKey } from "@/lib/server/api-v1";
import { getShift } from "@/lib/server/api-v1-reads";
import { updateShift } from "@/lib/server/api-v1-shifts";

export const dynamic = "force-dynamic";

export function GET(req: Request, { params }: { params: { id: string } }) {
  return withApiKey(req, "shifts:read", (ctx) => getShift(ctx, params.id));
}

export function PATCH(req: Request, { params }: { params: { id: string } }) {
  return withApiKey(req, "shifts:write", (ctx) => updateShift(ctx, params.id, req));
}
