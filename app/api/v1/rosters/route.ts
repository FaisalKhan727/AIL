import { withApiKey } from "@/lib/server/api-v1";
import { listRosters } from "@/lib/server/api-v1-reads";

export function GET(req: Request) {
  return withApiKey(req, "shifts:read", listRosters);
}
