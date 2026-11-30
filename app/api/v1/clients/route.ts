import { withApiKey } from "@/lib/server/api-v1";
import { listClients } from "@/lib/server/api-v1-reads";

export function GET(req: Request) {
  return withApiKey(req, "clients:read", listClients);
}
