// Fixed-window rate limiter shared by every server instance: counters live in
// Postgres (RateLimit table), one row per key and window, bumped with a single
// atomic INSERT ... ON CONFLICT ... RETURNING. If the database can't be
// reached the limiter falls back to a per-instance memory counter rather than
// letting everything through.
//
// Keys combine what is being limited with who: an account (email, user id,
// API key) and, where it helps, the caller's IP. The IP only comes from a
// proxy header when the deployment says the proxy can be trusted
// (TRUST_PROXY), so a forged X-Forwarded-For can't mint fresh buckets; and the
// per-account limits hold whatever IP is claimed.
import { prisma } from "@/lib/prisma";

export interface HitResult { ok: boolean; retryAfter: number; count: number; limit: number }

// ---- In-memory fallback (also used by unit tests through memoryHit)
interface Bucket { count: number; resetAt: number }
const buckets = new Map<string, Bucket>();
let lastSweep = 0;

export function memoryHit(key: string, limit: number, windowMs: number, now = Date.now()): HitResult {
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
  return { ok: b.count <= limit, retryAfter: Math.max(0, Math.ceil((b.resetAt - now) / 1000)), count: b.count, limit };
}

// ---- Postgres
/** Rows older than this are deleted now and then; no window is longer. */
const KEEP_MS = 24 * 3_600_000;
let lastPrune = 0;

async function prune(now: number) {
  if (now - lastPrune < 5 * 60_000) return;
  lastPrune = now;
  await prisma.$executeRaw`DELETE FROM "RateLimit" WHERE "windowStart" < ${new Date(now - KEEP_MS)}`.catch(() => {});
}

/**
 * Count one hit for `key`. ok=false once more than `limit` hits land in the
 * current window of `windowMs` (windows are aligned to the clock, so every
 * instance agrees on them).
 */
export async function hit(key: string, limit: number, windowMs: number, now = Date.now()): Promise<HitResult> {
  const start = Math.floor(now / windowMs) * windowMs;
  const retryAfter = Math.max(1, Math.ceil((start + windowMs - now) / 1000));
  try {
    const rows = await prisma.$queryRaw<{ count: number }[]>`
      INSERT INTO "RateLimit" ("key", "windowStart", "count") VALUES (${key.slice(0, 300)}, ${new Date(start)}, 1)
      ON CONFLICT ("key", "windowStart") DO UPDATE SET "count" = "RateLimit"."count" + 1
      RETURNING "count"`;
    const count = Number(rows[0]?.count ?? 1);
    void prune(now);
    return { ok: count <= limit, retryAfter, count, limit };
  } catch (e) {
    console.error("[rate-limit] database unavailable, using memory", e instanceof Error ? e.message : e);
    return memoryHit(key, limit, windowMs, now);
  }
}

/** The simple form: `max` hits per `windowSec` seconds. */
export function limit(key: string, max: number, windowSec: number): Promise<HitResult> {
  return hit(key, max, windowSec * 1000);
}

/** Forget a key, e.g. after a successful sign-in. */
export async function clear(key: string): Promise<void> {
  buckets.delete(key);
  await prisma.rateLimit.deleteMany({ where: { key } }).catch(() => {});
}

// ---- Client IP
type HeaderBag = Headers | Record<string, string | string[] | undefined> | undefined;

function header(headers: HeaderBag, name: string): string | undefined {
  if (!headers) return undefined;
  if (typeof (headers as Headers).get === "function") return (headers as Headers).get(name) ?? undefined;
  const v = (headers as Record<string, string | string[] | undefined>)[name];
  return Array.isArray(v) ? v[0] : v;
}

/** Whether proxy headers can be believed: TRUST_PROXY=true, or running on Vercel (which sets them itself). */
export function trustProxy(env: Record<string, string | undefined> = process.env): boolean {
  if (env.TRUST_PROXY === "true" || env.TRUST_PROXY === "1") return true;
  if (env.TRUST_PROXY === "false" || env.TRUST_PROXY === "0") return false;
  return Boolean(env.VERCEL);
}

/**
 * The caller's IP, or "unknown". Read only from TRUST_PROXY_HEADER (default
 * x-forwarded-for, first entry) and only when the proxy is trusted: the
 * proxy in front of the app must overwrite that header. Next.js route
 * handlers don't see the socket address, so without a trusted proxy it is
 * "unknown" and per-IP limits are skipped (per-account limits still apply).
 */
export function clientIp(headers: HeaderBag, env: Record<string, string | undefined> = process.env): string {
  if (!trustProxy(env)) return "unknown";
  const name = (env.TRUST_PROXY_HEADER || "x-forwarded-for").toLowerCase();
  const raw = header(headers, name)?.split(",")[0]?.trim();
  if (!raw || raw.length > 64 || !/^[0-9a-fA-F:.[\]]+$/.test(raw)) return "unknown";
  return raw;
}

/**
 * A per-IP limit. Passes when the IP is unknown, so every caller behind an
 * untrusted proxy doesn't end up sharing (and exhausting) one bucket.
 */
export async function hitIp(prefix: string, headers: HeaderBag, max: number, windowMs: number): Promise<HitResult> {
  const ip = clientIp(headers);
  if (ip === "unknown") return { ok: true, retryAfter: 0, count: 0, limit: max };
  return hit(`${prefix}:ip:${ip}`, max, windowMs);
}
