import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { jsonError, requireOwner } from "@/lib/api";
import { sendTest } from "@/lib/server/webhooks";

// Send a signed webhook.test event now and report what the endpoint answered.
export async function POST(_req: Request, { params }: { params: { id: string } }) {
  const auth = await requireOwner();
  if ("error" in auth) return auth.error;
  const ep = await prisma.webhookEndpoint.findFirst({ where: { id: params.id, companyId: auth.companyId } });
  if (!ep) return jsonError("not found", 404);
  if (!ep.active) return jsonError("Turn the endpoint on before testing it.", 400);
  const d = await sendTest(auth.companyId, ep.id);
  return NextResponse.json({ ok: d?.status === "SUCCEEDED", status: d?.status, httpStatus: d?.lastStatus ?? null, error: d?.lastError ?? null });
}
