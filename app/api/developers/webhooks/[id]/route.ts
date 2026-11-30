import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { jsonError, requireOwner } from "@/lib/api";
import { auditAdmin } from "@/lib/server/audit";
import { deleteEndpoint, endpointOut, endpointPatch, recentDeliveries, updateEndpoint } from "@/lib/server/webhook-admin";

/** The endpoint and its recent deliveries. */
export async function GET(_req: Request, { params }: { params: { id: string } }) {
  const auth = await requireOwner();
  if ("error" in auth) return auth.error;
  const ep = await prisma.webhookEndpoint.findFirst({ where: { id: params.id, companyId: auth.companyId } });
  if (!ep) return jsonError("not found", 404);
  return NextResponse.json({ endpoint: endpointOut(ep), deliveries: await recentDeliveries(auth.companyId, ep.id) });
}

export async function PATCH(req: Request, { params }: { params: { id: string } }) {
  const auth = await requireOwner();
  if ("error" in auth) return auth.error;
  const parsed = endpointPatch.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return jsonError(parsed.error.issues[0]?.message || "validation", 400);
  const r = await updateEndpoint(auth.companyId, params.id, parsed.data);
  if ("error" in r) return jsonError(r.error, r.status);
  await auditAdmin(auth, "webhook.updated", { targetType: "WEBHOOK_ENDPOINT", targetId: r.endpoint.id, summary: `Webhook endpoint changed: ${r.endpoint.url}`, meta: { fields: Object.keys(parsed.data) } });
  return NextResponse.json(endpointOut(r.endpoint));
}

export async function DELETE(_req: Request, { params }: { params: { id: string } }) {
  const auth = await requireOwner();
  if ("error" in auth) return auth.error;
  const gone = await deleteEndpoint(auth.companyId, params.id);
  if (!gone) return jsonError("not found", 404);
  await auditAdmin(auth, "webhook.deleted", { targetType: "WEBHOOK_ENDPOINT", targetId: gone.id, summary: `Webhook endpoint removed: ${gone.url}` });
  return NextResponse.json({ ok: true });
}
