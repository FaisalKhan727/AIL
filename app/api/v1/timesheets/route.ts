import { withApiKey } from "@/lib/server/api-v1";
import { listTimesheets } from "@/lib/server/api-v1-reads";

export function GET(req: Request) {
  return withApiKey(req, "timesheets:read", listTimesheets);
}
