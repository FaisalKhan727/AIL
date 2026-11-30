import { NextResponse } from "next/server";
import { requireFeature } from "@/lib/server/subscription";
import { jsonError, requireOwner } from "@/lib/api";
import { WEBHOOK_EVENTS } from "@/lib/platform/webhook-sign";
import { auditAdmin } from "@/lib/server/audit";
import { createEndpoint, endpointInput, endpointOut, listEndpoints } from "@/lib/server/webhook-admin";

export async function GET() {
  const auth = await requireOwner();
  if ("error" in auth) return auth.error;
  return NextResponse.json({ endpoints: (await listEndpoints(auth.companyId)).map(endpointOut), events: WEBHOOK_EVENTS });
}

// The signing secret is in this response only.
export async function POST(req: Request) {
  const auth = await requireOwner();
  if ("error" in auth) return auth.error;
  const gated = await requireFeature(auth.companyId, "publicApi");
  if (gated) return gated;
  const parsed = endpointInput.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return jsonError(parsed.error.issues[0]?.message || "validation", 400);
  const r = await createEndpoint(auth.companyId, parsed.data, auth.session.user.name ?? auth.userId);
  if ("error" in r) return jsonError(r.error, 400);
  await auditAdmin(auth, "webhook.created", { targetType: "WEBHOOK_ENDPOINT", targetId: r.endpoint.id, summary: `Webhook endpoint added: ${r.endpoint.url}`, meta: { events: r.endpoint.events } });
  return NextResponse.json({ ...endpointOut(r.endpoint), secret: r.secret }, { status: 201 });
}
