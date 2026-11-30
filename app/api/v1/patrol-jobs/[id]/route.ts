import { withApiKey } from "@/lib/server/api-v1";
import { getPatrolJob } from "@/lib/server/api-v1-patrols";

export const dynamic = "force-dynamic";

export function GET(req: Request, { params }: { params: { id: string } }) {
  return withApiKey(req, "patrols:read", (ctx) => getPatrolJob(ctx, params.id));
}
