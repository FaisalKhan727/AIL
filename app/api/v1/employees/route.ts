import { withApiKey } from "@/lib/server/api-v1";
import { listEmployees } from "@/lib/server/api-v1-reads";

export function GET(req: Request) {
  return withApiKey(req, "employees:read", listEmployees);
}
