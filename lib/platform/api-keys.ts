// Public API keys: format, hashing and scopes. No database access here, so
// it can be unit tested on its own (lib/server/api-v1.ts does the lookups).
//
//   vg_live_<prefix>_<secret>
//   prefix: 10 lowercase letters/digits, stored and shown in the console
//   secret: 40 letters/digits (about 238 bits), never stored
//
// Only sha256(whole key) is stored. A lookup is by prefix, then the hash is
// compared in constant time.
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

import { SCOPES, type Scope } from "@/lib/platform/scopes";
export { SCOPES, SCOPE_LABELS, type Scope } from "@/lib/platform/scopes";

const LOWER = "abcdefghijklmnopqrstuvwxyz0123456789";
const MIXED = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
const KEY_RE = /^vg_live_([a-z0-9]{10})_([A-Za-z0-9]{40})$/;

/** Uniform random characters (rejection sampling, no modulo bias). */
function randomChars(alphabet: string, n: number): string {
  let out = "";
  const max = 256 - (256 % alphabet.length);
  while (out.length < n) {
    for (const b of randomBytes(n * 2)) {
      if (b < max) out += alphabet[b % alphabet.length];
      if (out.length === n) break;
    }
  }
  return out;
}

export function generateKey(): { key: string; prefix: string; hash: string } {
  const prefix = randomChars(LOWER, 10);
  const key = `vg_live_${prefix}_${randomChars(MIXED, 40)}`;
  return { key, prefix, hash: hashKey(key) };
}

export function hashKey(key: string): string {
  return createHash("sha256").update(key).digest("hex");
}

/** The prefix of a well-formed key, or null. */
export function parseKey(key: string): { prefix: string } | null {
  const m = KEY_RE.exec(key);
  return m ? { prefix: m[1] } : null;
}

/**
 * The key in an Authorization header. null: no credential. "invalid": a
 * bearer header that isn't one of our keys.
 */
export function bearerKey(header: string | null | undefined): string | null | "invalid" {
  if (!header) return null;
  const m = /^Bearer\s+(\S+)\s*$/i.exec(header.trim());
  if (!m) return "invalid";
  return parseKey(m[1]) ? m[1] : "invalid";
}

export function hashMatches(key: string, storedHash: string): boolean {
  const a = Buffer.from(hashKey(key), "hex");
  const b = Buffer.from(storedHash, "hex");
  return a.length === b.length && timingSafeEqual(a, b);
}

export function isScope(s: string): s is Scope {
  return (SCOPES as readonly string[]).includes(s);
}

/** Whether a key with `granted` may do something that needs `needed`. shifts:write implies shifts:read. */
export function hasScope(granted: readonly string[], needed: Scope): boolean {
  if (granted.includes(needed)) return true;
  if (needed === "shifts:read" && granted.includes("shifts:write")) return true;
  return false;
}

export type KeyProblem = "revoked" | "expired" | null;
export function keyProblem(k: { revokedAt: Date | null; expiresAt: Date | null }, now = new Date()): KeyProblem {
  if (k.revokedAt) return "revoked";
  if (k.expiresAt && k.expiresAt.getTime() <= now.getTime()) return "expired";
  return null;
}

// ---- Cursor pagination: an opaque base64url of the last row's sort key and id
export function encodeCursor(parts: (string | number)[]): string {
  return Buffer.from(JSON.stringify(parts)).toString("base64url");
}

export function decodeCursor(c: string | null | undefined): (string | number)[] | null {
  if (!c) return null;
  try {
    const v = JSON.parse(Buffer.from(c, "base64url").toString("utf8"));
    return Array.isArray(v) && v.every((x) => typeof x === "string" || typeof x === "number") ? v : null;
  } catch {
    return null;
  }
}

export function pageLimit(raw: string | null | undefined, def = 50, max = 200): number | null {
  if (raw == null || raw === "") return def;
  if (!/^\d+$/.test(raw)) return null;
  const n = Number(raw);
  return n >= 1 && n <= max ? n : null;
}
