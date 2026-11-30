// Outbound webhooks. `emit()` records one WebhookDelivery per subscribed
// endpoint and returns; deliveries are sent by deliverDue(), which runs
// straight after emit (best effort, not awaited) and from the
// /api/cron/webhooks job, which retries failures with exponential backoff
// (lib/platform/webhook-sign.ts backoffMs) up to MAX_ATTEMPTS.
//
// A delivery is claimed (lockedUntil) before it is sent, so the immediate
// attempt and the cron job never both send it. Requests go out with a DNS
// lookup that refuses private addresses (unless allowed outside
// production), so an endpoint can't be pointed at internal services, also
// not by a DNS record that changes after the URL was checked.
import http from "node:http";
import https from "node:https";
import dns from "node:dns";
import { randomBytes } from "node:crypto";
import type { LookupFunction } from "node:net";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { decrypt } from "@/lib/crypto";
import { backoffMs, isPrivateAddress, MAX_ATTEMPTS, signPayload, urlPolicy, type WebhookEvent } from "@/lib/platform/webhook-sign";

const TIMEOUT_MS = 10_000;
const LOCK_MS = 60_000;

export const newEventId = () => `evt_${randomBytes(12).toString("base64url")}`;

/** Queue an event for every active endpoint of the company subscribed to it. Never throws. */
export async function emit(companyId: string, event: WebhookEvent, data: unknown): Promise<void> {
  try {
    const endpoints = await prisma.webhookEndpoint.findMany({ where: { companyId, active: true, events: { has: event } }, select: { id: true } });
    if (!endpoints.length) return;
    const eventId = newEventId();
    const payload = { id: eventId, type: event, apiVersion: "v1", createdAt: new Date().toISOString(), data } as Prisma.InputJsonValue;
    const rows = await prisma.$transaction(endpoints.map((e) => prisma.webhookDelivery.create({ data: { companyId, endpointId: e.id, event, eventId, payload }, select: { id: true } })));
    void deliverDue({ ids: rows.map((r) => r.id) }).catch((e) => console.error("[webhooks] immediate delivery", e));
  } catch (e) {
    console.error("[webhooks] emit failed", event, e instanceof Error ? e.message : e);
  }
}

/** Emit for several items of the same event (e.g. a batch of new shifts). */
export async function emitEach(companyId: string, event: WebhookEvent, items: unknown[]) {
  for (const it of items) await emit(companyId, event, it);
}

export interface PostResult { status: number | null; error: string | null; body: string }

const guardedLookup = (allowPrivate: boolean): LookupFunction => (hostname, options, cb) => {
  dns.lookup(hostname, { ...options, all: true }, (err, addresses) => {
    if (err) return (cb as (e: Error | null, a: string, f: number) => void)(err, "", 0);
    const list = (addresses as unknown as dns.LookupAddress[]) ?? [];
    const bad = !allowPrivate && list.some((a) => isPrivateAddress(a.address));
    if (bad || !list.length) return (cb as (e: Error | null, a: string, f: number) => void)(new Error(bad ? "refused: resolves to a private address" : "no address"), "", 0);
    if ((options as { all?: boolean }).all) return (cb as unknown as (e: null, a: dns.LookupAddress[]) => void)(null, list);
    (cb as (e: null, a: string, f: number) => void)(null, list[0].address, list[0].family);
  });
};

/** POST JSON without following redirects, with the SSRF-guarded lookup and a timeout. */
export function safePost(url: string, body: string, headers: Record<string, string>): Promise<PostResult> {
  const policy = urlPolicy();
  return new Promise((resolve) => {
    let u: URL;
    try { u = new URL(url); } catch { return resolve({ status: null, error: "invalid URL", body: "" }); }
    if (u.protocol !== "https:" && !(policy.allowPrivate && u.protocol === "http:")) return resolve({ status: null, error: "https required", body: "" });
    const lib = u.protocol === "https:" ? https : http;
    const req = lib.request(u, {
      method: "POST",
      headers: { "content-type": "application/json", "content-length": String(Buffer.byteLength(body)), "user-agent": "Vigilo-Webhooks/1", ...headers },
      lookup: guardedLookup(policy.allowPrivate),
      timeout: TIMEOUT_MS,
    }, (res) => {
      let text = "";
      res.setEncoding("utf8");
      res.on("data", (c: string) => { if (text.length < 1000) text += c; });
      res.on("end", () => resolve({ status: res.statusCode ?? null, error: null, body: text.slice(0, 1000) }));
    });
    req.on("timeout", () => req.destroy(new Error("timed out")));
    req.on("error", (e) => resolve({ status: null, error: e.message.slice(0, 300), body: "" }));
    req.end(body);
  });
}

async function attempt(id: string): Promise<void> {
  const d = await prisma.webhookDelivery.findUnique({ where: { id }, include: { endpoint: true } });
  if (!d || d.status !== "PENDING") return;
  const body = JSON.stringify(d.payload);
  let secret: string;
  try { secret = decrypt(d.endpoint.secretEnc); } catch { secret = ""; }
  const r = d.endpoint.active && secret
    ? await safePost(d.endpoint.url, body, { "vigilo-signature": signPayload(secret, body), "vigilo-event": d.event, "vigilo-delivery": d.id, "vigilo-event-id": d.eventId })
    : { status: null, error: d.endpoint.active ? "signing secret unavailable" : "endpoint disabled", body: "" };
  const attempts = d.attempts + 1;
  const ok = r.status !== null && r.status >= 200 && r.status < 300;
  await prisma.webhookDelivery.update({
    where: { id: d.id },
    data: ok
      ? { status: "SUCCEEDED", attempts, lastStatus: r.status, lastError: null, deliveredAt: new Date(), lockedUntil: null }
      : {
          status: attempts >= MAX_ATTEMPTS || !d.endpoint.active ? "FAILED" : "PENDING",
          attempts, lastStatus: r.status, lastError: r.error ?? `HTTP ${r.status}${r.body ? `: ${r.body.slice(0, 200)}` : ""}`,
          nextAttemptAt: new Date(Date.now() + backoffMs(attempts)), lockedUntil: null,
        },
  });
}

/**
 * Send deliveries that are due (or the given ones), claiming each first.
 * Returns how many were attempted.
 */
export async function deliverDue(opts: { ids?: string[]; limit?: number } = {}): Promise<number> {
  const now = new Date();
  const due = await prisma.webhookDelivery.findMany({
    where: {
      status: "PENDING",
      ...(opts.ids ? { id: { in: opts.ids } } : { nextAttemptAt: { lte: now } }),
      OR: [{ lockedUntil: null }, { lockedUntil: { lt: now } }],
    },
    orderBy: { nextAttemptAt: "asc" },
    take: opts.limit ?? 100,
    select: { id: true },
  });
  let n = 0;
  await Promise.all(due.map(async ({ id }) => {
    const claim = await prisma.webhookDelivery.updateMany({
      where: { id, status: "PENDING", OR: [{ lockedUntil: null }, { lockedUntil: { lt: new Date() } }] },
      data: { lockedUntil: new Date(Date.now() + LOCK_MS) },
    });
    if (claim.count !== 1) return;
    n++;
    await attempt(id).catch(async (e) => {
      console.error("[webhooks] attempt", id, e);
      await prisma.webhookDelivery.update({ where: { id }, data: { lockedUntil: null } }).catch(() => {});
    });
  }));
  return n;
}

/** A one-off signed `webhook.test` event to an endpoint, sent now; the result is recorded like any delivery. */
export async function sendTest(companyId: string, endpointId: string) {
  const eventId = newEventId();
  const payload = { id: eventId, type: "webhook.test", apiVersion: "v1", createdAt: new Date().toISOString(), data: { message: "Test event from Vigilo" } };
  const row = await prisma.webhookDelivery.create({ data: { companyId, endpointId, event: "webhook.test", eventId, payload } });
  await deliverDue({ ids: [row.id] });
  // A test isn't retried.
  await prisma.webhookDelivery.updateMany({ where: { id: row.id, status: "PENDING" }, data: { status: "FAILED" } });
  return prisma.webhookDelivery.findUnique({ where: { id: row.id } });
}
