// Rotating QR codes for clock-in at a site. A tablet at the site (the kiosk)
// shows a code that changes every minute; a guard scans it with their phone
// to prove they're there. The code is an HMAC of the site and the minute, so
// it can't be predicted without the site's secret and goes stale quickly.
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

export const QR_WINDOW_MS = 60_000;
export const QR_CODE_LENGTH = 10;
/** How often the kiosk redraws its code (it changes each window). */
export const KIOSK_REFRESH_MS = 30_000;

export function qrWindow(now: number = Date.now()): number {
  return Math.floor(now / QR_WINDOW_MS);
}

/** The code for a site in a given window: 10 url-safe characters. */
export function qrCode(secret: string, siteId: string, window: number): string {
  return createHmac("sha256", secret).update(`${siteId}.${window}`).digest("base64url").slice(0, QR_CODE_LENGTH);
}

export function currentQrCode(secret: string, siteId: string, now: number = Date.now()) {
  const w = qrWindow(now);
  return { code: qrCode(secret, siteId, w), window: w, expiresAt: new Date((w + 2) * QR_WINDOW_MS) };
}

function sameString(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/**
 * Accepts the current window's code and the previous one's, so a code is
 * good for between one and two minutes after it's shown.
 */
export function verifyQrCode(secret: string, siteId: string, code: string, now: number = Date.now()): boolean {
  if (typeof code !== "string" || code.length !== QR_CODE_LENGTH || !/^[A-Za-z0-9_-]+$/.test(code)) return false;
  const w = qrWindow(now);
  // Check both windows without an early exit, so timing says nothing.
  const current = sameString(qrCode(secret, siteId, w), code);
  const previous = sameString(qrCode(secret, siteId, w - 1), code);
  return current || previous;
}

/** A fresh random secret or kiosk token: 24 random bytes, url-safe. */
export function newToken(bytes = 24): string {
  return randomBytes(bytes).toString("base64url");
}

/** The link a kiosk's QR code encodes. */
export function qrLink(origin: string, siteId: string, code: string): string {
  return `${origin.replace(/\/$/, "")}/m/qr?s=${encodeURIComponent(siteId)}&c=${encodeURIComponent(code)}`;
}
