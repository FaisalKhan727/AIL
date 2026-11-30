// Structured logging: one JSON object per line on stdout (info) or stderr
// (warn, error), with the request id when there is one. Secrets are redacted
// by key (password, token, secret, authorization, cookie, …) and by shape
// (bearer tokens, staff-app tokens, JWT-looking strings), so a log line never
// carries a credential even when a whole request body is logged.
//
//   log.info("cron.done", { cron: "attendance", ms: 120 })
//   log.error("api.error", { route: "/api/shifts", err })
//
// Errors also go to Sentry when SENTRY_DSN is set (lib/sentry.ts).

import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";

export type Level = "debug" | "info" | "warn" | "error";

interface Ctx { requestId: string; route?: string }
const store = new AsyncLocalStorage<Ctx>();

const SECRET_KEY = /pass(word)?|secret|token|authorization|cookie|api[-_]?key|otp|^code$|codehash|private|signature|dsn|credential/i;
const SECRET_VALUE: [RegExp, string][] = [
  [/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer [redacted]"],
  [/\bvgm_[A-Za-z0-9_-]{20,}/g, "vgm_[redacted]"],
  [/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]+/g, "[redacted-jwt]"],
  [/\b(sk|rk|pk)_(live|test)_[A-Za-z0-9]{10,}/g, "$1_$2_[redacted]"],
  [/(postgres(?:ql)?:\/\/[^:/\s]+:)[^@\s]+@/gi, "$1[redacted]@"],
];

export function redactString(s: string): string {
  let out = s;
  for (const [re, rep] of SECRET_VALUE) out = out.replace(re, rep);
  return out;
}

/** A copy of v with secrets replaced, safe to log. Handles cycles and Errors. */
export function redact(v: unknown, depth = 0, seen = new WeakSet<object>()): unknown {
  if (v === null || v === undefined) return v;
  if (typeof v === "string") return redactString(v);
  if (typeof v === "bigint") return v.toString();
  if (typeof v !== "object") return v;
  if (v instanceof Date) return v.toISOString();
  if (v instanceof Error) {
    return { name: v.name, message: redactString(v.message), stack: v.stack ? redactString(v.stack).split("\n").slice(0, 12).join("\n") : undefined, ...(typeof (v as { code?: unknown }).code === "string" ? { code: (v as unknown as { code: string }).code } : {}) };
  }
  if (seen.has(v)) return "[circular]";
  if (depth > 6) return "[deep]";
  seen.add(v);
  if (Array.isArray(v)) return v.slice(0, 50).map((x) => redact(x, depth + 1, seen));
  const out: Record<string, unknown> = {};
  for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
    out[k] = SECRET_KEY.test(k) && x !== null && x !== undefined && x !== "" ? "[redacted]" : redact(x, depth + 1, seen);
  }
  return out;
}

const ORDER: Record<Level, number> = { debug: 10, info: 20, warn: 30, error: 40 };
const minLevel = (): number => ORDER[(process.env.LOG_LEVEL as Level) ?? "info"] ?? ORDER.info;

/** The JSON line for a log entry (exported for tests). */
export function format(level: Level, msg: string, fields: Record<string, unknown> = {}): string {
  const ctx = store.getStore();
  const body = redact(fields) as Record<string, unknown>;
  return JSON.stringify({ ts: new Date().toISOString(), level, msg, ...(ctx ? { requestId: ctx.requestId, ...(ctx.route ? { route: ctx.route } : {}) } : {}), ...body });
}

function write(level: Level, msg: string, fields?: Record<string, unknown>) {
  if (ORDER[level] < minLevel()) return;
  const line = format(level, msg, fields);
  if (level === "warn" || level === "error") process.stderr.write(line + "\n");
  else process.stdout.write(line + "\n");
}

export const log = {
  debug: (msg: string, fields?: Record<string, unknown>) => write("debug", msg, fields),
  info: (msg: string, fields?: Record<string, unknown>) => write("info", msg, fields),
  warn: (msg: string, fields?: Record<string, unknown>) => write("warn", msg, fields),
  /** Logs and, when SENTRY_DSN is set, reports `fields.err` (or msg) to Sentry. */
  error: (msg: string, fields: Record<string, unknown> = {}) => {
    write("error", msg, fields);
    void import("@/lib/sentry").then((s) => s.captureException(fields.err ?? new Error(msg), { msg, ...fields, requestId: currentRequestId() })).catch(() => {});
  },
};

/** The id of the request being handled, if any. */
export function currentRequestId(): string | undefined {
  return store.getStore()?.requestId;
}

/** A request's id: the caller's x-request-id (if sane) or a new one. */
export function requestIdFrom(req?: Request | null): string {
  const given = req?.headers.get("x-request-id");
  return given && /^[A-Za-z0-9._-]{8,80}$/.test(given) ? given : randomUUID();
}

/** Run fn with a request id (and route) attached to every log line inside it. */
export function withRequestContext<T>(ctx: { requestId?: string; route?: string }, fn: () => T): T {
  return store.run({ requestId: ctx.requestId ?? randomUUID(), route: ctx.route }, fn);
}

/**
 * Wraps a route handler: a request id for its logs (echoed as x-request-id),
 * and unexpected errors logged, reported and answered with a generic 500
 * that carries the id so support can find the log line.
 */
export function withLogging<A extends unknown[]>(route: string, handler: (req: Request, ...rest: A) => Promise<Response>) {
  return async (req: Request, ...rest: A): Promise<Response> => {
    const requestId = requestIdFrom(req);
    return withRequestContext({ requestId, route }, async () => {
      try {
        const res = await handler(req, ...rest);
        try { res.headers.set("x-request-id", requestId); } catch { /* immutable headers */ }
        return res;
      } catch (err) {
        log.error("api.unhandled", { err, method: req.method });
        return new Response(JSON.stringify({ error: "Something went wrong. Try again, and contact support if it keeps happening.", requestId }), { status: 500, headers: { "content-type": "application/json", "x-request-id": requestId } });
      }
    });
  };
}
