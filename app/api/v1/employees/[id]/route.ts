import { withApiKey } from "@/lib/server/api-v1";
import { getEmployee } from "@/lib/server/api-v1-reads";

export const dynamic = "force-dynamic";

export function GET(req: Request, { params }: { params: { id: string } }) {
  return withApiKey(req, "employees:read", (ctx) => getEmployee(ctx, params.id));
}
