import { withApiKey } from "@/lib/server/api-v1";
import { getSite } from "@/lib/server/api-v1-reads";

export function GET(req: Request, { params }: { params: { id: string } }) {
  return withApiKey(req, "sites:read", (ctx) => getSite(ctx, params.id));
}
