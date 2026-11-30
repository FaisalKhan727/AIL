import { NextResponse } from "next/server";
import { requireClient } from "@/lib/api";
import { guarded, portalScope } from "@/lib/server/client-portal";
import { clientEntryPhoto, portalFieldOps } from "@/lib/server/field-ops/portal";
import { imageResponse } from "@/lib/server/field-ops/common";

export async function GET(_req: Request, { params }: { params: { id: string } }) {
  const auth = await requireClient();
  if ("error" in auth) return auth.error;
  return guarded(async () => {
    if (!(await portalFieldOps(auth.companyId)).activityLog) return NextResponse.json({ error: "not found" }, { status: 404 });
    const scope = await portalScope(auth);
    const p = await clientEntryPhoto(auth.companyId, scope.siteIds, params.id);
    if (!p) return NextResponse.json({ error: "Photo not found" }, { status: 404 });
    return imageResponse(p.mime, p.data);
  });
}
