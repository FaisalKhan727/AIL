import { NextResponse } from "next/server";
import { requireClient } from "@/lib/api";
import { guarded, portalScope } from "@/lib/server/client-portal";
import { portalFieldOps } from "@/lib/server/field-ops/portal";

export async function GET() {
  const auth = await requireClient();
  if ("error" in auth) return auth.error;
  return guarded(async () => {
    const [scope, fieldOps] = await Promise.all([portalScope(auth), portalFieldOps(auth.companyId)]);
    return NextResponse.json({
      name: auth.name,
      client: scope.client.name,
      company: scope.companyName,
      tz: scope.tz,
      showNames: scope.showNames,
      // Field operations sections the company shares (lib/server/field-ops/portal.ts).
      features: fieldOps,
      // Sections the company shares with this client (Settings → Client portal).
      sections: scope.sections.filter((s) => (s !== "activity" || fieldOps.activityLog) && (s !== "visitors" || fieldOps.visitorLog)),
      sites: scope.sites.filter((s) => s.active).map((s) => ({ id: s.id, name: s.name, address: s.address })),
    });
  });
}
