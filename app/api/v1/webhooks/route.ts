import { NextResponse } from "next/server";
import { audit } from "@/lib/server/audit";
import { v1Error, withApiKey } from "@/lib/server/api-v1";
import { createEndpoint, endpointInput, endpointOut, listEndpoints } from "@/lib/server/webhook-admin";

export const dynamic = "force-dynamic";

export function GET(req: Request) {
  return withApiKey(req, "webhooks:manage", async (ctx) => NextResponse.json({ data: (await listEndpoints(ctx.companyId)).map(endpointOut), nextCursor: null }));
}

// The signing secret is returned once, in this response.
export function POST(req: Request) {
  return withApiKey(req, "webhooks:manage", async (ctx) => {
    const parsed = endpointInput.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return v1Error("invalid_request", parsed.error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; "), 400);
    const r = await createEndpoint(ctx.companyId, parsed.data, ctx.actor.actorName);
    if ("error" in r) return v1Error("invalid_request", r.error, 400);
    await audit({ companyId: ctx.companyId, ...ctx.actor, action: "webhook.created", targetType: "WEBHOOK_ENDPOINT", targetId: r.endpoint.id, summary: `Webhook endpoint added: ${r.endpoint.url}`, meta: { events: r.endpoint.events, via: "api" } });
    return NextResponse.json({ data: { ...endpointOut(r.endpoint), secret: r.secret } }, { status: 201 });
  });
}
