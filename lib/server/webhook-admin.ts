// Managing webhook endpoints, shared by the console (Developers page) and
// the public API (webhooks:manage). Every function is scoped by companyId.
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { encrypt } from "@/lib/crypto";
import { checkWebhookUrl, isWebhookEvent, newWebhookSecret, urlPolicy, WEBHOOK_EVENTS } from "@/lib/platform/webhook-sign";
import { iso } from "@/lib/server/api-v1";

export const MAX_ENDPOINTS = 20;

export const endpointInput = z.object({
  url: z.string().trim().min(1).max(500),
  description: z.string().trim().max(200).nullish(),
  events: z.array(z.string()).min(1, "Choose at least one event").max(WEBHOOK_EVENTS.length),
  active: z.boolean().optional(),
});
export const endpointPatch = endpointInput.partial();

type EndpointRow = { id: string; url: string; description: string | null; events: string[]; active: boolean; createdAt: Date };
export const endpointOut = (e: EndpointRow) => ({ id: e.id, object: "webhook_endpoint", url: e.url, description: e.description, events: e.events, active: e.active, createdAt: iso(e.createdAt) });

function problems(d: { url?: string; events?: string[] }): string | null {
  if (d.url !== undefined) {
    const bad = checkWebhookUrl(d.url, urlPolicy());
    if (bad) return bad;
  }
  if (d.events) {
    const unknown = d.events.filter((e) => !isWebhookEvent(e));
    if (unknown.length) return `Unknown event${unknown.length > 1 ? "s" : ""}: ${unknown.join(", ")}. Use ${WEBHOOK_EVENTS.join(", ")}.`;
  }
  return null;
}

export async function listEndpoints(companyId: string) {
  return prisma.webhookEndpoint.findMany({ where: { companyId }, orderBy: { createdAt: "asc" } });
}

export async function createEndpoint(companyId: string, input: z.infer<typeof endpointInput>, createdBy: string | null): Promise<{ error: string } | { endpoint: EndpointRow; secret: string }> {
  const bad = problems(input);
  if (bad) return { error: bad };
  if ((await prisma.webhookEndpoint.count({ where: { companyId } })) >= MAX_ENDPOINTS) return { error: `Up to ${MAX_ENDPOINTS} webhook endpoints per company.` };
  const secret = newWebhookSecret();
  const endpoint = await prisma.webhookEndpoint.create({
    data: { companyId, url: input.url, description: input.description ?? null, events: Array.from(new Set(input.events)), active: input.active ?? true, secretEnc: encrypt(secret), createdBy },
  });
  return { endpoint, secret };
}

export async function updateEndpoint(companyId: string, id: string, input: z.infer<typeof endpointPatch>): Promise<{ error: string; status: number } | { endpoint: EndpointRow }> {
  const cur = await prisma.webhookEndpoint.findFirst({ where: { id, companyId } });
  if (!cur) return { error: "Webhook endpoint not found.", status: 404 };
  const bad = problems(input);
  if (bad) return { error: bad, status: 400 };
  const endpoint = await prisma.webhookEndpoint.update({
    where: { id: cur.id },
    data: {
      ...(input.url !== undefined ? { url: input.url } : {}),
      ...(input.description !== undefined ? { description: input.description ?? null } : {}),
      ...(input.events ? { events: Array.from(new Set(input.events)) } : {}),
      ...(input.active !== undefined ? { active: input.active } : {}),
    },
  });
  return { endpoint };
}

export async function deleteEndpoint(companyId: string, id: string): Promise<EndpointRow | null> {
  const cur = await prisma.webhookEndpoint.findFirst({ where: { id, companyId } });
  if (!cur) return null;
  await prisma.webhookEndpoint.delete({ where: { id: cur.id } });
  return cur;
}

export async function recentDeliveries(companyId: string, endpointId: string, take = 25) {
  const rows = await prisma.webhookDelivery.findMany({
    where: { companyId, endpointId }, orderBy: { createdAt: "desc" }, take,
    select: { id: true, event: true, eventId: true, status: true, attempts: true, lastStatus: true, lastError: true, createdAt: true, deliveredAt: true, nextAttemptAt: true },
  });
  return rows.map((r) => ({ ...r, createdAt: iso(r.createdAt), deliveredAt: iso(r.deliveredAt), nextAttemptAt: iso(r.nextAttemptAt) }));
}
