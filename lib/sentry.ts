// Server error reporting to Sentry without the SDK: one envelope per error
// over fetch, only when SENTRY_DSN is set. Context is redacted (lib/log.ts)
// before it leaves the server, repeats of the same error are dropped for a
// minute, and a slow or failing Sentry never delays or breaks a request.

import { randomUUID } from "node:crypto";
import { redact, redactString } from "@/lib/log";

interface Dsn { url: string; key: string; dsn: string }

export function parseDsn(dsn: string | undefined): Dsn | null {
  if (!dsn) return null;
  try {
    const u = new URL(dsn);
    const project = u.pathname.replace(/^\/+|\/+$/g, "");
    if (!u.username || !project || !/^https?:$/.test(u.protocol)) return null;
    const base = project.includes("/") ? project.slice(0, project.lastIndexOf("/")) + "/" : "";
    const id = project.slice(project.lastIndexOf("/") + 1);
    return { url: `${u.protocol}//${u.host}/${base}api/${id}/envelope/`, key: u.username, dsn };
  } catch {
    return null;
  }
}

/** Stack frames in Sentry's shape (oldest first). */
function frames(stack: string | undefined) {
  if (!stack) return [];
  return stack.split("\n").slice(1, 30).map((l) => {
    const m = /at (?:(.+?) \()?(.+?):(\d+):(\d+)\)?$/.exec(l.trim());
    return m ? { function: m[1] ?? "?", filename: m[2], lineno: Number(m[3]), colno: Number(m[4]), in_app: !m[2].includes("node_modules") } : { function: l.trim() };
  }).reverse();
}

/** The envelope body for one error event (exported for tests). */
export function buildEnvelope(dsn: Dsn, err: unknown, context: Record<string, unknown> = {}, now = new Date()) {
  const e = err instanceof Error ? err : new Error(typeof err === "string" ? err : "Non-error thrown");
  const eventId = randomUUID().replace(/-/g, "");
  const { requestId, route, ...extra } = context as { requestId?: string; route?: string } & Record<string, unknown>;
  delete (extra as Record<string, unknown>).err;
  const event = {
    event_id: eventId,
    timestamp: now.getTime() / 1000,
    platform: "node",
    level: "error",
    environment: process.env.SENTRY_ENVIRONMENT || process.env.VERCEL_ENV || process.env.NODE_ENV || "production",
    release: process.env.SENTRY_RELEASE || process.env.VERCEL_GIT_COMMIT_SHA || undefined,
    server_name: process.env.HOSTNAME || undefined,
    tags: { ...(route ? { route } : {}), ...(requestId ? { request_id: requestId } : {}) },
    exception: { values: [{ type: e.name, value: redactString(e.message), stacktrace: { frames: frames(e.stack ? redactString(e.stack) : undefined) } }] },
    extra: redact(extra),
  };
  const header = { event_id: eventId, sent_at: now.toISOString(), dsn: dsn.dsn };
  return { eventId, body: `${JSON.stringify(header)}\n${JSON.stringify({ type: "event" })}\n${JSON.stringify(event)}\n` };
}

const recent = new Map<string, number>();

export async function captureException(err: unknown, context: Record<string, unknown> = {}): Promise<string | null> {
  const dsn = parseDsn(process.env.SENTRY_DSN);
  if (!dsn) return null;
  const sig = err instanceof Error ? `${err.name}:${err.message}` : String(err);
  const now = Date.now();
  if ((recent.get(sig) ?? 0) > now - 60_000) return null;
  recent.set(sig, now);
  if (recent.size > 500) for (const [k, t] of recent) if (t < now - 60_000) recent.delete(k);
  const { eventId, body } = buildEnvelope(dsn, err, context);
  try {
    await fetch(dsn.url, {
      method: "POST",
      headers: { "content-type": "application/x-sentry-envelope", "x-sentry-auth": `Sentry sentry_version=7, sentry_key=${dsn.key}, sentry_client=vigilo-fetch/1.0` },
      body,
      signal: AbortSignal.timeout(3000),
    });
    return eventId;
  } catch {
    return null;
  }
}
