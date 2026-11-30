import { withApiKey } from "@/lib/server/api-v1";
import { getClient } from "@/lib/server/api-v1-reads";

export const dynamic = "force-dynamic";

export function GET(req: Request, { params }: { params: { id: string } }) {
  return withApiKey(req, "clients:read", (ctx) => getClient(ctx, params.id));
}
