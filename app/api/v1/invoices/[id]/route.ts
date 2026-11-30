import { withApiKey } from "@/lib/server/api-v1";
import { getInvoice } from "@/lib/server/api-v1-reads";

export const dynamic = "force-dynamic";

export function GET(req: Request, { params }: { params: { id: string } }) {
  return withApiKey(req, "invoices:read", (ctx) => getInvoice(ctx, params.id));
}
