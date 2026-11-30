// Webhook signing and the SSRF guard for endpoint URLs. Pure functions.
//
// Each delivery carries  Vigilo-Signature: t=<unix seconds>,v1=<hex>
// where hex = HMAC-SHA256(secret, "<t>.<raw body>"). Receivers recompute it,
// compare in constant time and reject timestamps older than a few minutes.
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { isIP } from "node:net";

export const WEBHOOK_EVENTS = [
  "shift.created",
  "shift.updated",
  "shift.deleted",
  "timesheet.approved",
  "invoice.issued",
  "incident.created",
] as const;
export type WebhookEvent = (typeof WEBHOOK_EVENTS)[number];

export const isWebhookEvent = (e: string): e is WebhookEvent => (WEBHOOK_EVENTS as readonly string[]).includes(e);

export function newWebhookSecret(): string {
  return `whsec_${randomBytes(24).toString("base64url")}`;
}

export function signPayload(secret: string, body: string, ts = Math.floor(Date.now() / 1000)): string {
  const mac = createHmac("sha256", secret).update(`${ts}.${body}`).digest("hex");
  return `t=${ts},v1=${mac}`;
}

/** Receiver-side check (used by tests and documented for integrators). */
export function verifySignature(secret: string, body: string, header: string, toleranceSec = 300, now = Math.floor(Date.now() / 1000)): boolean {
  const parts = Object.fromEntries(header.split(",").map((p) => p.trim().split("=", 2) as [string, string]));
  const ts = Number(parts.t);
  if (!Number.isFinite(ts) || !parts.v1 || Math.abs(now - ts) > toleranceSec) return false;
  const want = createHmac("sha256", secret).update(`${ts}.${body}`).digest("hex");
  const a = Buffer.from(parts.v1, "hex"), b = Buffer.from(want, "hex");
  return a.length === b.length && timingSafeEqual(a, b);
}

// ---- SSRF guard
function v4ToInt(ip: string): number {
  return ip.split(".").reduce((n, o) => (n << 8) + Number(o), 0) >>> 0;
}
const V4_BLOCKS: [string, number][] = [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16],
  ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15],
  ["198.51.100.0", 24], ["203.0.113.0", 24], ["224.0.0.0", 4], ["240.0.0.0", 4],
];

/** Loopback, private, link-local, carrier-grade NAT, multicast, reserved and documentation ranges. */
export function isPrivateAddress(ip: string): boolean {
  const kind = isIP(ip);
  if (kind === 4) {
    const n = v4ToInt(ip);
    return V4_BLOCKS.some(([base, bits]) => (n >>> (32 - bits)) === (v4ToInt(base) >>> (32 - bits)));
  }
  if (kind === 6) {
    const s = ip.toLowerCase().replace(/^\[|\]$/g, "");
    if (s === "::" || s === "::1") return true;
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(s);
    if (mapped) return isPrivateAddress(mapped[1]);
    if (/^::ffff:[0-9a-f]{1,4}:[0-9a-f]{1,4}$/.test(s)) return true; // mapped, hex form: refuse rather than decode
    const first = parseInt(s.split(":")[0] || "0", 16);
    if ((first & 0xfe00) === 0xfc00) return true; // fc00::/7 unique local
    if ((first & 0xffc0) === 0xfe80) return true; // fe80::/10 link local
    if ((first & 0xff00) === 0xff00) return true; // multicast
    if (s.startsWith("64:ff9b:") || s.startsWith("2001:db8:")) return true; // NAT64, documentation
    return false;
  }
  return true; // not an IP at all: refuse
}

export interface UrlPolicy { allowPrivate: boolean }

/** Whether webhooks may go to private addresses and plain http: never in production unless WEBHOOK_ALLOW_PRIVATE=true. */
export function urlPolicy(env: Record<string, string | undefined> = process.env): UrlPolicy {
  return { allowPrivate: env.NODE_ENV !== "production" || env.WEBHOOK_ALLOW_PRIVATE === "true" };
}

/** Problems with an endpoint URL as entered (the address it resolves to is checked again at delivery). */
export function checkWebhookUrl(raw: string, policy: UrlPolicy): string | null {
  let u: URL;
  try { u = new URL(raw); } catch { return "Enter a full URL, like https://example.com/hooks/vigilo."; }
  if (u.username || u.password) return "The URL can't contain a username or password.";
  if (u.protocol !== "https:" && !(policy.allowPrivate && u.protocol === "http:")) return "Webhook URLs must use https.";
  if (raw.length > 500) return "That URL is too long.";
  const host = u.hostname.replace(/^\[|\]$/g, "");
  if (!policy.allowPrivate) {
    if (/^(localhost|.*\.localhost|.*\.local|.*\.internal)$/i.test(host)) return "Webhook URLs can't point at a local or internal host.";
    if (isIP(host) && isPrivateAddress(host)) return "Webhook URLs can't point at a private or reserved address.";
  }
  return null;
}

/** Retry schedule after a failed attempt n (1-based): 30s, 2m, 8m, 32m, ~2h. Six attempts in all. */
export const MAX_ATTEMPTS = 6;
export function backoffMs(attempt: number): number {
  return 30_000 * 4 ** Math.max(0, attempt - 1);
}
