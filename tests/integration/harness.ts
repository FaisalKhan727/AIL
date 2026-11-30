// Seeds companies and calls route handlers as a chosen user.
import { randomBytes } from "node:crypto";
import { prisma } from "@/lib/prisma";
import { generateKey, type Scope } from "@/lib/platform/api-keys";
import { SCOPES } from "@/lib/platform/scopes";

type G = { __session: unknown; __headers: Headers };
const g = globalThis as unknown as G;
const g2 = g;

export function asAdmin(a: { id: string; companyId: string; role: string; name: string }) {
  g.__session = { user: { id: a.id, companyId: a.companyId, role: a.role, name: a.name, tv: 0, signedInAt: Date.now() }, expires: new Date(Date.now() + 3_600_000).toISOString() };
  g.__headers = new Headers();
}
export function asClient(c: { id: string; companyId: string; clientId: string; name: string }) {
  g.__session = { user: { id: c.id, companyId: c.companyId, clientId: c.clientId, role: "CLIENT", name: c.name, tv: 0, signedInAt: Date.now() }, expires: new Date(Date.now() + 3_600_000).toISOString() };
  g.__headers = new Headers();
}
/** A staff app (guard) cookie session. */
export function asGuard(g: { id: string; companyId: string }) {
  g2.__session = { user: { id: g.id, companyId: g.companyId, role: "GUARD", name: "Guard" }, expires: new Date(Date.now() + 3_600_000).toISOString() };
  g2.__headers = new Headers();
}
export function asNobody() {
  g.__session = null;
  g.__headers = new Headers();
}
/** Bearer-token callers (API keys): no cookie session, the header on the request. */
export function asBearer(token: string) {
  g.__session = null;
  g.__headers = new Headers({ authorization: `Bearer ${token}` });
}

type Handler = (req: Request, ctx: { params: any }) => Promise<Response> | Response;

export async function call(handler: Handler, opts: { method?: string; path?: string; body?: unknown; params?: Record<string, string>; headers?: Record<string, string> } = {}) {
  const headers = new Headers(opts.headers);
  for (const [k, v] of g.__headers) if (!headers.has(k)) headers.set(k, v);
  if (opts.body !== undefined) headers.set("content-type", "application/json");
  const req = new Request(`http://localhost${opts.path ?? "/"}`, { method: opts.method ?? "GET", headers, body: opts.body === undefined ? undefined : JSON.stringify(opts.body) });
  const res = await handler(req, { params: opts.params ?? {} });
  const text = await res.text();
  let json: unknown = null;
  try { json = text ? JSON.parse(text) : null; } catch { json = text; }
  return { status: res.status, json: json as Record<string, unknown> & { data?: unknown }, headers: res.headers, text };
}

const tag = () => randomBytes(4).toString("hex");

export async function seedCompany(label: string) {
  const t = tag();
  const company = await prisma.company.create({ data: { name: `${label} Security ${t}`, slug: `${label.toLowerCase()}-${t}` } });
  const companyId = company.id;
  const owner = await prisma.adminUser.create({ data: { email: `owner-${t}@${label.toLowerCase()}.test`, passwordHash: "x", name: `${label} Owner`, role: "OWNER", companyId } });
  const manager = await prisma.adminUser.create({ data: { email: `mgr-${t}@${label.toLowerCase()}.test`, passwordHash: "x", name: `${label} Manager`, role: "MANAGER", companyId } });
  const client = await prisma.client.create({ data: { companyId, name: `${label} Client` } });
  const otherClient = await prisma.client.create({ data: { companyId, name: `${label} Other client` } });
  const site = await prisma.site.create({ data: { companyId, name: `${label} Site`, address: "1 Test St", clientId: client.id } });
  const otherSite = await prisma.site.create({ data: { companyId, name: `${label} Other site`, address: "2 Test St", clientId: otherClient.id } });
  const guard = await prisma.guard.create({ data: { companyId, firstName: label, lastName: "Guard", phone: `+614${String(Math.floor(Math.random() * 1e8)).padStart(8, "0")}` } });
  const now = Date.now();
  const roster = await prisma.roster.create({ data: { companyId, name: `${label} roster`, startDate: new Date(now - 7 * 86_400_000), endDate: new Date(now + 7 * 86_400_000) } });
  const start = new Date(now - 2 * 86_400_000);
  const shift = await prisma.shift.create({
    data: {
      companyId, rosterId: roster.id, siteId: site.id, guardId: guard.id, startAt: start, endAt: new Date(start.getTime() + 8 * 3_600_000),
      confirmCode: `T${tag()}`.slice(0, 8).toUpperCase(), status: "WORKED", tsStatus: "APPROVED", tsApprovedAt: new Date(), tsApprovedBy: "seed",
    },
  });
  const invoice = await prisma.invoice.create({
    data: { companyId, number: 1001, clientId: client.id, periodStart: start, periodEnd: new Date(now), status: "SENT", issuedAt: new Date(), lines: { create: [{ description: "Guarding", quantity: 8, unitPrice: 50 }] } },
  });
  const incident = await prisma.incident.create({ data: { companyId, ref: 1, siteId: site.id, guardId: guard.id, type: "THEFT", severity: "LOW", narrative: "Seeded" } });
  const otherIncident = await prisma.incident.create({ data: { companyId, ref: 2, siteId: otherSite.id, type: "THEFT", severity: "LOW", narrative: "At the other client" } });
  const conversation = await prisma.conversation.create({
    data: { companyId, kind: "GROUP", title: `${label} group`, createdByType: "ADMIN", createdBy: owner.id, members: { create: [{ companyId, memberType: "ADMIN", adminUserId: owner.id, role: "OWNER" }] } },
  });
  const clientUser = await prisma.clientUser.create({ data: { companyId, clientId: client.id, email: `client-${t}@${label.toLowerCase()}.test`, name: `${label} Client user`, passwordHash: "x" } });
  const key = await apiKey(companyId, [...SCOPES]);
  await prisma.auditEvent.create({ data: { companyId, actorType: "SYSTEM", action: "test.seeded", summary: `${label} seeded` } });
  return { company, companyId, owner, manager, client, otherClient, site, otherSite, guard, roster, shift, invoice, incident, otherIncident, conversation, clientUser, key };
}

export async function apiKey(companyId: string, scopes: Scope[], extra: { revokedAt?: Date; expiresAt?: Date } = {}) {
  const k = generateKey();
  const row = await prisma.apiKey.create({ data: { companyId, name: `test ${k.prefix}`, prefix: k.prefix, hash: k.hash, scopes, createdBy: "test", ...extra } });
  return { ...row, key: k.key };
}

export type Seeded = Awaited<ReturnType<typeof seedCompany>>;
