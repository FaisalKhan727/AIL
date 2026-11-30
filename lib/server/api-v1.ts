// Public API v1 plumbing: API key authentication, scopes, per-key rate
// limit, the error format and cursor pagination. Every handler gets the
// key's companyId and must scope every query by it.
import { NextResponse } from "next/server";
import { hasFeature } from "@/lib/server/subscription";
import { prisma } from "@/lib/prisma";
import { hit } from "@/lib/rate-limit";
import { bearerKey, decodeCursor, encodeCursor, hasScope, hashMatches, keyProblem, pageLimit, parseKey, type Scope } from "@/lib/platform/api-keys";
import type { Actor } from "@/lib/server/audit";

/** Requests per key per minute. */
export const API_RATE_LIMIT = 600;

export interface ApiContext {
  keyId: string;
  companyId: string;
  scopes: string[];
  actor: Actor;
  url: URL;
}

export function v1Error(code: string, message: string, status: number, headers?: Record<string, string>) {
  return NextResponse.json({ error: { code, message } }, { status, headers });
}

export const notFound = (what = "Resource") => v1Error("not_found", `${what} not found.`, 404);

/** The key behind the request, or a v1 error response. */
export async function authenticateApiKey(req: Request): Promise<ApiContext | NextResponse> {
  const raw = bearerKey(req.headers.get("authorization"));
  const unauth = (m: string) => v1Error("unauthorized", m, 401, { "www-authenticate": "Bearer" });
  if (raw === null) return unauth("Send an API key as Authorization: Bearer vg_live_...");
  if (raw === "invalid") return unauth("That isn't a valid API key.");
  const { prefix } = parseKey(raw)!;
  const row = await prisma.apiKey.findUnique({ where: { prefix } });
  if (!row || !hashMatches(raw, row.hash)) return unauth("That isn't a valid API key.");
  const problem = keyProblem(row);
  if (problem) return unauth(problem === "revoked" ? "This API key has been revoked." : "This API key has expired.");
  // The plan must include the API (a company that downgrades keeps its keys, but they stop working).
  if (!(await hasFeature(row.companyId, "publicApi"))) return v1Error("payment_required", "Your plan doesn't include the public API. An owner can upgrade in Billing.", 402);
  if (!row.lastUsedAt || Date.now() - row.lastUsedAt.getTime() > 60_000) {
    await prisma.apiKey.update({ where: { id: row.id }, data: { lastUsedAt: new Date() } }).catch(() => {});
  }
  return {
    keyId: row.id,
    companyId: row.companyId,
    scopes: row.scopes,
    actor: { actorType: "API_KEY", actorId: row.id, actorName: `API key ${row.name}` },
    url: new URL(req.url),
  };
}

/**
 * Wrap a v1 handler: authenticate, check the scope, apply the per-key rate
 * limit, and turn unexpected errors into a 500 in the v1 format.
 */
export async function withApiKey(req: Request, scope: Scope, handler: (ctx: ApiContext) => Promise<Response>): Promise<Response> {
  try {
    const ctx = await authenticateApiKey(req);
    if (ctx instanceof NextResponse) return ctx;
    const rl = await hit(`api:${ctx.keyId}`, API_RATE_LIMIT, 60_000);
    const rlHeaders = { "x-ratelimit-limit": String(API_RATE_LIMIT), "x-ratelimit-remaining": String(Math.max(0, API_RATE_LIMIT - rl.count)), "x-ratelimit-reset": String(rl.retryAfter) };
    if (!rl.ok) return v1Error("rate_limited", "Too many requests for this API key. Slow down and retry after the reset.", 429, { ...rlHeaders, "retry-after": String(rl.retryAfter) });
    if (!hasScope(ctx.scopes, scope)) return v1Error("forbidden", `This API key doesn't have the ${scope} scope.`, 403, rlHeaders);
    const res = await handler(ctx);
    for (const [k, v] of Object.entries(rlHeaders)) res.headers.set(k, v);
    return res;
  } catch (e) {
    // Next.js signals "this route is dynamic" by throwing; let it through.
    if ((e as { digest?: string })?.digest === "DYNAMIC_SERVER_USAGE") throw e;
    console.error("[api v1]", e);
    return v1Error("internal", "Something went wrong on our side. Try again.", 500);
  }
}

// ---- Pagination
export interface Page { limit: number; after: (string | number)[] | null }

/** ?limit (1–200, default 50) and ?cursor, or a 400 response. */
export function readPage(url: URL): Page | NextResponse {
  const limit = pageLimit(url.searchParams.get("limit"));
  if (limit === null) return v1Error("invalid_request", "limit must be a whole number from 1 to 200.", 400);
  const c = url.searchParams.get("cursor");
  const after = decodeCursor(c);
  if (c && !after) return v1Error("invalid_request", "cursor isn't valid. Use nextCursor from the previous page.", 400);
  return { limit, after };
}

/** Rows fetched with take: limit + 1 become one page and the cursor for the next. */
export function pageOf<T, O>(rows: T[], limit: number, cursorOf: (row: T) => (string | number)[], map: (row: T) => O) {
  const more = rows.length > limit;
  const page = rows.slice(0, limit);
  return NextResponse.json({ data: page.map(map), nextCursor: more && page.length ? encodeCursor(cursorOf(page[page.length - 1])) : null });
}

/** Keyset condition for rows ordered by id. */
export function afterId(page: Page): { id?: { gt: string } } {
  return page.after && typeof page.after[0] === "string" ? { id: { gt: page.after[0] } } : {};
}

export function isoDateParam(url: URL, name: string): Date | null | "invalid" {
  const v = url.searchParams.get(name);
  if (!v) return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? "invalid" : d;
}

export const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);
export const num = (d: { toString(): string } | null | undefined) => (d == null ? null : Number(d.toString()));
