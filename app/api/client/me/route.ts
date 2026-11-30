import { NextResponse } from "next/server";
import { requireClient } from "@/lib/api";
import { guarded, portalScope } from "@/lib/server/client-portal";

export async function GET() {
  const auth = await requireClient();
  if ("error" in auth) return auth.error;
  return guarded(async () => {
    const scope = await portalScope(auth);
    return NextResponse.json({
      name: auth.name,
      client: scope.client.name,
      company: scope.companyName,
      tz: scope.tz,
      showNames: scope.showNames,
      sites: scope.sites.filter((s) => s.active).map((s) => ({ id: s.id, name: s.name, address: s.address })),
    });
  });
}
