import { withApiKey } from "@/lib/server/api-v1";
import { listSites } from "@/lib/server/api-v1-reads";

export function GET(req: Request) {
  return withApiKey(req, "sites:read", listSites);
}
