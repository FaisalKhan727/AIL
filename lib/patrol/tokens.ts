// Checkpoint identifiers: the random token behind a checkpoint's QR label
// (/c/<token>) and registered NFC tag UIDs. Pure and isomorphic: used by the
// server, the console and the staff app.

/** 18 random bytes, base64url: 24 characters, 144 bits. */
export const CHECKPOINT_TOKEN_LENGTH = 24;
const TOKEN_RE = /^[A-Za-z0-9_-]{24}$/;

function base64url(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  const b64 = typeof btoa === "function" ? btoa(bin) : Buffer.from(bytes).toString("base64");
  return b64.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** A fresh, unguessable checkpoint token. */
export function newCheckpointToken(): string {
  const bytes = new Uint8Array(18);
  globalThis.crypto.getRandomValues(bytes);
  return base64url(bytes);
}

export function isCheckpointToken(v: unknown): v is string {
  return typeof v === "string" && TOKEN_RE.test(v);
}

/** The short code printed on a label under the QR code, for people to match labels to checkpoints. */
export function shortCode(token: string): string {
  return token.slice(0, 6).toUpperCase();
}

/** The link a checkpoint's QR label encodes. A phone camera opens it in the staff app. */
export function checkpointUrl(origin: string, token: string): string {
  return `${origin.replace(/\/$/, "")}/c/${token}`;
}

/**
 * The token in something a QR reader returned: a /c/<token> link (from any
 * host, since labels outlive domain changes) or the bare token. null otherwise.
 */
export function tokenFromScan(raw: string): string | null {
  const v = raw.trim();
  if (isCheckpointToken(v)) return v;
  try {
    const u = new URL(v);
    const m = u.pathname.match(/^\/(?:m\/)?c\/([A-Za-z0-9_-]+)\/?$/);
    if (m && isCheckpointToken(m[1])) return m[1];
  } catch {
    /* not a URL */
  }
  return null;
}

/**
 * NFC tag UIDs as stored: upper-case hex without separators. Web NFC gives
 * "04:a2:3b:4c:5d:6e:80"; readers and people type "04A23B4C5D6E80",
 * "04-a2-3b…" or with spaces. UIDs are 4, 7 or 10 bytes on common tags; we
 * accept 4 to 16 bytes. null when it isn't a UID.
 */
export function normaliseNfcUid(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const hex = raw.trim().replace(/^0x/i, "").replace(/[\s:.-]/g, "").toUpperCase();
  if (!/^[0-9A-F]+$/.test(hex) || hex.length % 2 !== 0 || hex.length < 8 || hex.length > 32) return null;
  return hex;
}

/** "04:A2:3B:4C" for display. */
export function formatNfcUid(uid: string): string {
  return uid.match(/.{1,2}/g)?.join(":") ?? uid;
}
