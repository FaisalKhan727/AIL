import { NextResponse } from "next/server";
import { audit } from "@/lib/server/audit";
import { notFound, v1Error, withApiKey } from "@/lib/server/api-v1";
import { deleteEndpoint, endpointOut, endpointPatch, updateEndpoint } from "@/lib/server/webhook-admin";

export function PATCH(req: Request, { params }: { params: { id: string } }) {
  return withApiKey(req, "webhooks:manage", async (ctx) => {
    const parsed = endpointPatch.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return v1Error("invalid_request", parsed.error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; "), 400);
    const r = await updateEndpoint(ctx.companyId, params.id, parsed.data);
    if ("error" in r) return r.status === 404 ? notFound("Webhook endpoint") : v1Error("invalid_request", r.error, r.status);
    await audit({ companyId: ctx.companyId, ...ctx.actor, action: "webhook.updated", targetType: "WEBHOOK_ENDPOINT", targetId: r.endpoint.id, summary: `Webhook endpoint changed: ${r.endpoint.url}`, meta: { fields: Object.keys(parsed.data), via: "api" } });
    return NextResponse.json({ data: endpointOut(r.endpoint) });
  });
}

export function DELETE(req: Request, { params }: { params: { id: string } }) {
  return withApiKey(req, "webhooks:manage", async (ctx) => {
    const gone = await deleteEndpoint(ctx.companyId, params.id);
    if (!gone) return notFound("Webhook endpoint");
    await audit({ companyId: ctx.companyId, ...ctx.actor, action: "webhook.deleted", targetType: "WEBHOOK_ENDPOINT", targetId: gone.id, summary: `Webhook endpoint removed: ${gone.url}`, meta: { via: "api" } });
    return NextResponse.json({ data: { id: gone.id, deleted: true } });
  });
}
