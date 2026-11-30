import { withApiKey } from "@/lib/server/api-v1";
import { listInvoices } from "@/lib/server/api-v1-reads";

export function GET(req: Request) {
  return withApiKey(req, "invoices:read", listInvoices);
}
