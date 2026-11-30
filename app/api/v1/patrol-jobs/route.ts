import { withApiKey } from "@/lib/server/api-v1";
import { listPatrolJobs } from "@/lib/server/api-v1-patrols";

export const dynamic = "force-dynamic";

export function GET(req: Request) {
  return withApiKey(req, "patrols:read", listPatrolJobs);
}
