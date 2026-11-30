// TOTP (RFC 6238) and HOTP (RFC 4226) with node:crypto only.
// SHA-1, 6 digits, 30-second steps: what every authenticator app expects.
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";

const B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
export const STEP_SECONDS = 30;
export const DIGITS = 6;

export function base32Encode(buf: Buffer): string {
  let bits = 0, value = 0, out = "";
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += B32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}

export function base32Decode(s: string): Buffer {
  const clean = s.toUpperCase().replace(/[\s=-]/g, "");
  let bits = 0, value = 0;
  const out: number[] = [];
  for (const ch of clean) {
    const i = B32.indexOf(ch);
    if (i < 0) throw new Error("invalid base32");
    value = (value << 5) | i;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

/** A new 160-bit secret, base32 (the length RFC 4226 recommends). */
export function newSecret(): string {
  return base32Encode(randomBytes(20));
}

export function hotp(key: Buffer, counter: number, digits = DIGITS, algo: "sha1" | "sha256" | "sha512" = "sha1"): string {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter));
  const mac = createHmac(algo, key).update(msg).digest();
  const off = mac[mac.length - 1] & 0x0f;
  const bin = ((mac[off] & 0x7f) << 24) | (mac[off + 1] << 16) | (mac[off + 2] << 8) | mac[off + 3];
  return String(bin % 10 ** digits).padStart(digits, "0");
}

export const stepAt = (ms: number) => Math.floor(ms / 1000 / STEP_SECONDS);

export function totp(secretB32: string, ms = Date.now()): string {
  return hotp(base32Decode(secretB32), stepAt(ms));
}

/**
 * The time step a code matches, within ±`window` steps of now, or null.
 * Only steps after `lastStep` are accepted, so a code that was already used
 * (or an older one) is refused: the caller stores the returned step.
 */
export function verifyTotp(secretB32: string, code: string, opts: { now?: number; window?: number; lastStep?: number | null } = {}): number | null {
  const c = code.replace(/\s/g, "");
  if (!/^\d{6}$/.test(c)) return null;
  const key = base32Decode(secretB32);
  const now = stepAt(opts.now ?? Date.now());
  const w = opts.window ?? 1;
  let match: number | null = null;
  // Check every step (no early return) so timing doesn't reveal which matched.
  for (let s = now - w; s <= now + w; s++) {
    const a = Buffer.from(hotp(key, s));
    if (timingSafeEqual(a, Buffer.from(c)) && match === null) match = s;
  }
  if (match === null) return null;
  if (opts.lastStep != null && match <= opts.lastStep) return null;
  return match;
}

export function otpauthUrl(secretB32: string, account: string, issuer = "Vigilo"): string {
  const label = encodeURIComponent(`${issuer}:${account}`);
  return `otpauth://totp/${label}?secret=${secretB32}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=${DIGITS}&period=${STEP_SECONDS}`;
}

// ---- Recovery codes
const RC_ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789"; // no 0/o, 1/l/i

/** 10 one-time codes like `k7m2p-x9qr4`: about 49 bits each. */
export function newRecoveryCodes(n = 10): string[] {
  return Array.from({ length: n }, () => {
    const b = randomBytes(10);
    const chars = Array.from(b, (x) => RC_ALPHABET[x % RC_ALPHABET.length]).join("");
    return `${chars.slice(0, 5)}-${chars.slice(5)}`;
  });
}

export const normaliseRecoveryCode = (c: string) => c.toLowerCase().replace(/[^a-z0-9]/g, "");
export const looksLikeRecoveryCode = (c: string) => normaliseRecoveryCode(c).length === 10 && !/^\d+$/.test(c.trim());

export function hashRecoveryCode(c: string): string {
  return createHash("sha256").update(`vigilo-rc:${normaliseRecoveryCode(c)}`).digest("hex");
}
