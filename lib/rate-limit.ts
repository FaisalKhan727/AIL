// A small fixed-window rate limiter kept in memory.
//
// It is per server instance: with several instances (or serverless
// functions) each keeps its own count, so the real limit is higher. It is a
// brake on scripted password guessing and SMS abuse, not an exact quota. The
// per-number limits in lib/guard-otp.ts live in the database and hold across
// instances.

interface Bucket { count: number; resetAt: number }
const buckets = new Map<string, Bucket>();
let lastSweep = 0;

/** Count one hit for `key`. Returns ok=false once more than `limit` hits land inside `windowMs`. */
export function hit(key: string, limit: number, windowMs: number, now = Date.now()): { ok: boolean; retryAfter: number } {
  if (now - lastSweep > 60_000) {
    for (const [k, b] of buckets) if (b.resetAt <= now) buckets.delete(k);
    lastSweep = now;
  }
  let b = buckets.get(key);
  if (!b || b.resetAt <= now) {
    b = { count: 0, resetAt: now + windowMs };
    buckets.set(key, b);
  }
  b.count++;
  return { ok: b.count <= limit, retryAfter: Math.max(0, Math.ceil((b.resetAt - now) / 1000)) };
}

/** Forget a key, e.g. after a successful sign-in. */
export function clear(key: string): void {
  buckets.delete(key);
}

type HeaderBag = Headers | Record<string, string | string[] | undefined> | undefined;

/** Best-effort client IP from proxy headers (Vercel and most hosts set x-forwarded-for). */
export function clientIp(headers: HeaderBag): string {
  const get = (name: string): string | undefined => {
    if (!headers) return undefined;
    if (typeof (headers as Headers).get === "function") return (headers as Headers).get(name) ?? undefined;
    const v = (headers as Record<string, string | string[] | undefined>)[name];
    return Array.isArray(v) ? v[0] : v;
  };
  return (get("x-forwarded-for")?.split(",")[0] ?? get("x-real-ip") ?? "unknown").trim();
}
