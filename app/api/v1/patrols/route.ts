import { withApiKey } from "@/lib/server/api-v1";
import { listPatrols } from "@/lib/server/api-v1-patrols";

export const dynamic = "force-dynamic";

export function GET(req: Request) {
  return withApiKey(req, "patrols:read", listPatrols);
}
