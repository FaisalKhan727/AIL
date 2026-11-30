// Bearer-token sessions for the native staff apps. The web staff app (/m)
// keeps using the NextAuth cookie; a native app signs in with the same SMS
// code and gets an opaque token it sends as `Authorization: Bearer <token>`.
// Only the token's sha256 is stored, so a database leak doesn't hand out
// working sessions.
import { createHash, randomBytes } from "node:crypto";
import { prisma } from "@/lib/prisma";

export const TOKEN_PREFIX = "vgm_";
/** Sessions expire this long after they were last used. */
export const SESSION_TTL_MS = 90 * 24 * 3_600_000;
/** lastUsedAt/expiresAt are written at most this often per session. */
const TOUCH_EVERY_MS = 60_000;

const TOKEN_RE = /^vgm_[A-Za-z0-9_-]{43}$/;

export function newToken(): string {
  return TOKEN_PREFIX + randomBytes(32).toString("base64url");
}

export function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

/**
 * The token in an Authorization header. null: no bearer credential was sent
 * (fall back to the cookie). "invalid": a bearer header that can't be ours,
 * which is refused rather than silently ignored.
 */
export function parseBearer(header: string | null | undefined): string | null | "invalid" {
  if (!header) return null;
  const m = /^Bearer\s+(\S+)\s*$/i.exec(header.trim());
  if (!m) return /^bearer\b/i.test(header.trim()) ? "invalid" : null;
  return TOKEN_RE.test(m[1]) ? m[1] : "invalid";
}

export interface SessionRow {
  id: string;
  companyId: string;
  guardId: string | null;
  adminUserId: string | null;
  expiresAt: Date;
  revokedAt: Date | null;
  lastUsedAt: Date;
}

/** Why a stored session can't be used now, or null when it can. */
export function sessionProblem(s: Pick<SessionRow, "expiresAt" | "revokedAt"> | null, now = new Date()): "unknown" | "revoked" | "expired" | null {
  if (!s) return "unknown";
  if (s.revokedAt) return "revoked";
  if (s.expiresAt.getTime() <= now.getTime()) return "expired";
  return null;
}

export async function createMobileSession(input: { companyId: string; guardId: string; deviceName?: string | null; platform: string }) {
  const token = newToken();
  const now = new Date();
  const row = await prisma.mobileSession.create({
    data: {
      companyId: input.companyId,
      guardId: input.guardId,
      tokenHash: hashToken(token),
      deviceName: input.deviceName?.slice(0, 80) || null,
      platform: input.platform,
      lastUsedAt: now,
      expiresAt: new Date(now.getTime() + SESSION_TTL_MS),
    },
  });
  return { token, session: row };
}

/**
 * The session behind a bearer token, or null when it's unknown, revoked or
 * expired. The lookup is by hash (an indexed equality on a digest), so the
 * response time doesn't depend on how much of the token was right. Using
 * the session extends it (rolling expiry).
 */
export async function authenticateToken(token: string, now = new Date()): Promise<SessionRow | null> {
  const row = await prisma.mobileSession.findUnique({
    where: { tokenHash: hashToken(token) },
    select: { id: true, companyId: true, guardId: true, adminUserId: true, expiresAt: true, revokedAt: true, lastUsedAt: true },
  });
  if (sessionProblem(row, now) || !row) return null;
  if (now.getTime() - row.lastUsedAt.getTime() > TOUCH_EVERY_MS) {
    await prisma.mobileSession.update({
      where: { id: row.id },
      data: { lastUsedAt: now, expiresAt: new Date(now.getTime() + SESSION_TTL_MS) },
    }).catch(() => {});
  }
  return row;
}

/** Sign a guard out of every native app and stop pushes to their devices (deactivated, removed). */
export async function revokeGuardMobileAccess(guardId: string) {
  await prisma.$transaction([
    prisma.mobileSession.updateMany({ where: { guardId, revokedAt: null }, data: { revokedAt: new Date() } }),
    prisma.deviceToken.deleteMany({ where: { guardId } }),
  ]);
}
