import { NextResponse } from "next/server";
import { requireClient } from "@/lib/api";
import { guarded } from "@/lib/server/client-portal";
import { serviceReportsForClient } from "@/lib/server/service-reports";

// Service reports issued to this client, newest first, each with its view link.
export async function GET() {
  const auth = await requireClient();
  if ("error" in auth) return auth.error;
  return guarded(async () => {
    const rows = await serviceReportsForClient(auth.companyId, auth.clientId);
    return NextResponse.json({
      reports: rows.map((r) => ({ id: r.id, from: r.from, to: r.to, issuedAt: r.issuedAt, url: r.publicToken ? `/r/${r.publicToken}` : null })),
    });
  });
}
