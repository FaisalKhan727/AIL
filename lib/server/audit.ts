// Company-wide audit trail. Append-only: events are written here and read by
// the owner-only Audit log page; there is deliberately no code path that
// updates or deletes an AuditEvent (retention, if ever needed, is a database
// job, not an API).
//
// `audit()` never throws and never blocks the action it records on anything
// but one insert: a failure is logged to the console and the request goes on.
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { clientIp } from "@/lib/rate-limit";

export type ActorType = "ADMIN" | "GUARD" | "CLIENT" | "SUBCONTRACTOR" | "SYSTEM" | "API_KEY";

export interface AuditInput {
  companyId: string;
  actorType: ActorType;
  actorId?: string | null;
  actorName?: string | null;
  action: string;
  targetType?: string | null;
  targetId?: string | null;
  summary: string;
  meta?: Record<string, unknown> | null;
  /** Where the request came from; read from the current request when left out. */
  headers?: Headers | Record<string, string | string[] | undefined> | null;
  ip?: string | null;
  userAgent?: string | null;
}

export interface Actor { actorType: ActorType; actorId: string | null; actorName: string | null }

/** The actor for an admin route's `auth` (lib/api.ts AdminAuth). */
export function adminActor(auth: { userId: string; session?: { user?: { name?: string | null; email?: string | null } } }): Actor {
  return { actorType: "ADMIN", actorId: auth.userId, actorName: auth.session?.user?.name || auth.session?.user?.email || "Admin" };
}

export const ACTION_RE = /^[a-z][a-z0-9_]*(\.[a-z0-9_]+)+$/;
const SECRET_KEY = /pass(word)?|secret|token|hash|otp|code|key$/i;

/** Drop anything that looks like a credential before it reaches the log. */
export function scrubMeta(meta: unknown, depth = 0): unknown {
  if (meta == null || depth > 4) return meta ?? null;
  if (Array.isArray(meta)) return meta.slice(0, 100).map((m) => scrubMeta(m, depth + 1));
  if (meta instanceof Date) return meta.toISOString();
  if (typeof meta === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(meta as Record<string, unknown>)) {
      out[k] = SECRET_KEY.test(k) && typeof v === "string" ? "[redacted]" : scrubMeta(v, depth + 1);
    }
    return out;
  }
  if (typeof meta === "string") return meta.slice(0, 1000);
  return meta;
}

async function requestHeaders(): Promise<Headers | null> {
  try {
    const { headers } = await import("next/headers");
    return headers() as unknown as Headers;
  } catch {
    return null; // outside a request (cron, scripts, tests)
  }
}

export async function audit(e: AuditInput): Promise<void> {
  try {
    if (!e.companyId || !ACTION_RE.test(e.action)) {
      console.error("[audit] refused malformed event", e.action);
      return;
    }
    const h = e.headers ?? (e.ip === undefined || e.userAgent === undefined ? await requestHeaders() : null);
    const get = (n: string) => {
      if (!h) return undefined;
      if (typeof (h as Headers).get === "function") return (h as Headers).get(n) ?? undefined;
      const v = (h as Record<string, string | string[] | undefined>)[n];
      return Array.isArray(v) ? v[0] : v;
    };
    const ip = e.ip !== undefined ? e.ip : h ? clientIp(h as Headers) : null;
    await prisma.auditEvent.create({
      data: {
        companyId: e.companyId,
        actorType: e.actorType,
        actorId: e.actorId ?? null,
        actorName: e.actorName?.slice(0, 200) ?? null,
        action: e.action,
        targetType: e.targetType ?? null,
        targetId: e.targetId ?? null,
        summary: e.summary.slice(0, 500),
        ip: ip && ip !== "unknown" ? ip : null,
        userAgent: (e.userAgent !== undefined ? e.userAgent : get("user-agent"))?.slice(0, 300) ?? null,
        meta: e.meta ? (scrubMeta(e.meta) as Prisma.InputJsonValue) : undefined,
      },
    });
  } catch (err) {
    console.error("[audit] could not record", e?.action, err instanceof Error ? err.message : err);
  }
}

/** Shorthand for admin routes: `await auditAdmin(auth, "guard.created", {...})`. */
export function auditAdmin(
  auth: { userId: string; companyId: string; session?: { user?: { name?: string | null; email?: string | null } } },
  action: string,
  rest: Omit<AuditInput, "companyId" | "actorType" | "actorId" | "actorName" | "action">,
): Promise<void> {
  return audit({ companyId: auth.companyId, ...adminActor(auth), action, ...rest });
}
