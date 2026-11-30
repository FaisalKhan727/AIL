// Second factor for admins (and client portal users): TOTP plus ten one-time
// recovery codes. See lib/platform/totp.ts for the algorithm.
//
// Sign-in (lib/auth.ts): after the password checks out, a user with MFA gets
// no session. authorize() throws MFA_REQUIRED:<ticket>, a short-lived signed
// ticket naming the user; the login page asks for the code and signs in again
// with { mfaToken, code }. Only then is the session issued.
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import QRCode from "qrcode";
import { prisma } from "@/lib/prisma";
import { decrypt, encrypt } from "@/lib/crypto";
import { clear, hit } from "@/lib/rate-limit";
import { hashRecoveryCode, looksLikeRecoveryCode, newRecoveryCodes, newSecret, otpauthUrl, verifyTotp } from "@/lib/platform/totp";

export type MfaUserType = "ADMIN" | "CLIENT";
export interface MfaUser { type: MfaUserType; id: string; companyId: string; email: string }

/** Wrong codes allowed per user per 15 minutes before further tries are refused. */
export const CODE_ATTEMPTS = 5;
const CODE_WINDOW_MS = 15 * 60_000;
const TICKET_TTL_MS = 5 * 60_000;

export async function getFactor(type: MfaUserType, userId: string) {
  return prisma.mfaFactor.findUnique({ where: { userType_userId: { userType: type, userId } } });
}

export async function mfaEnabled(type: MfaUserType, userId: string): Promise<boolean> {
  const f = await getFactor(type, userId);
  return Boolean(f?.enabledAt);
}

/**
 * Start (or restart) enrolment: a fresh secret, unconfirmed until a code
 * from it is entered. Refused while MFA is on (disable it first).
 */
export async function startEnrolment(u: MfaUser): Promise<{ secret: string; otpauth: string; qr: string } | { error: string }> {
  const cur = await getFactor(u.type, u.id);
  if (cur?.enabledAt) return { error: "Two-step sign-in is already on. Turn it off first to set up a new device." };
  const secret = newSecret();
  await prisma.mfaFactor.upsert({
    where: { userType_userId: { userType: u.type, userId: u.id } },
    update: { secretEnc: encrypt(secret), enabledAt: null, lastUsedStep: null, recoveryCodes: [], companyId: u.companyId },
    create: { userType: u.type, userId: u.id, companyId: u.companyId, secretEnc: encrypt(secret) },
  });
  const otpauth = otpauthUrl(secret, u.email);
  const qr = await QRCode.toDataURL(otpauth, { margin: 1, width: 220 });
  return { secret, otpauth, qr };
}

/** Confirm enrolment with a code from the app; returns the recovery codes (shown once). */
export async function confirmEnrolment(u: MfaUser, code: string): Promise<{ recoveryCodes: string[] } | { error: string; status: number }> {
  if (!(await hit(`mfa:${u.type}:${u.id}`, CODE_ATTEMPTS, CODE_WINDOW_MS)).ok) return { error: "Too many codes tried. Wait 15 minutes and try again.", status: 429 };
  const f = await getFactor(u.type, u.id);
  if (!f) return { error: "Start setup first.", status: 400 };
  if (f.enabledAt) return { error: "Two-step sign-in is already on.", status: 409 };
  const step = verifyTotp(decrypt(f.secretEnc), code);
  if (step === null) return { error: "That code isn't right. Check the time on your phone and try the newest code.", status: 400 };
  const codes = newRecoveryCodes();
  const done = await prisma.mfaFactor.updateMany({
    where: { id: f.id, enabledAt: null },
    data: { enabledAt: new Date(), lastUsedStep: step, recoveryCodes: codes.map(hashRecoveryCode) },
  });
  if (done.count !== 1) return { error: "Two-step sign-in is already on.", status: 409 };
  return { recoveryCodes: codes };
}

export type CodeCheck = { ok: true; method: "totp" | "recovery"; recoveryLeft: number } | { ok: false; reason: "invalid" | "rate_limited" | "not_enrolled" };

/**
 * Check a second-factor code for an enrolled user: a TOTP code (each time
 * step accepted once, ±1 step of clock drift) or an unused recovery code
 * (removed as it is used). Attempts are rate limited per user.
 */
export async function verifySecondFactor(type: MfaUserType, userId: string, rawCode: string): Promise<CodeCheck> {
  if (!(await hit(`mfa:${type}:${userId}`, CODE_ATTEMPTS, CODE_WINDOW_MS)).ok) return { ok: false, reason: "rate_limited" };
  const f = await getFactor(type, userId);
  if (!f?.enabledAt) return { ok: false, reason: "not_enrolled" };
  const code = rawCode.trim();
  if (looksLikeRecoveryCode(code)) {
    const h = hashRecoveryCode(code);
    // One statement removes the code only if it is still there, so two
    // simultaneous sign-ins can't both spend it.
    const rows = await prisma.$queryRaw<{ left: number }[]>`
      UPDATE "MfaFactor" SET "recoveryCodes" = array_remove("recoveryCodes", ${h}), "updatedAt" = now()
      WHERE "id" = ${f.id} AND ${h} = ANY("recoveryCodes")
      RETURNING cardinality("recoveryCodes") AS "left"`;
    if (!rows.length) return { ok: false, reason: "invalid" };
    await clear(`mfa:${type}:${userId}`);
    return { ok: true, method: "recovery", recoveryLeft: Number(rows[0].left) };
  }
  const step = verifyTotp(decrypt(f.secretEnc), code, { lastStep: f.lastUsedStep });
  if (step === null) return { ok: false, reason: "invalid" };
  // Compare-and-set on the last step: a replayed code loses the race.
  const done = await prisma.mfaFactor.updateMany({
    where: { id: f.id, OR: [{ lastUsedStep: null }, { lastUsedStep: { lt: step } }] },
    data: { lastUsedStep: step },
  });
  if (done.count !== 1) return { ok: false, reason: "invalid" };
  await clear(`mfa:${type}:${userId}`);
  return { ok: true, method: "totp", recoveryLeft: f.recoveryCodes.length };
}

export async function disableMfa(type: MfaUserType, userId: string) {
  await prisma.mfaFactor.deleteMany({ where: { userType: type, userId } });
}

export async function regenerateRecoveryCodes(type: MfaUserType, userId: string): Promise<string[]> {
  const codes = newRecoveryCodes();
  await prisma.mfaFactor.update({ where: { userType_userId: { userType: type, userId } }, data: { recoveryCodes: codes.map(hashRecoveryCode) } });
  return codes;
}

// ---- Sign-in ticket ("password accepted, code still needed")
function ticketKey(): Buffer {
  const s = process.env.NEXTAUTH_SECRET;
  if (!s) throw new Error("NEXTAUTH_SECRET is not set");
  return createHmac("sha256", s).update("vigilo-mfa-ticket").digest();
}

export interface Ticket { t: MfaUserType; u: string; tv: number; exp: number }

export function issueTicket(type: MfaUserType, userId: string, tokenVersion: number, now = Date.now()): string {
  const body = Buffer.from(JSON.stringify({ t: type, u: userId, tv: tokenVersion, exp: now + TICKET_TTL_MS, n: randomBytes(6).toString("base64url") })).toString("base64url");
  const mac = createHmac("sha256", ticketKey()).update(body).digest("base64url");
  return `${body}.${mac}`;
}

export function readTicket(ticket: string, now = Date.now()): Ticket | null {
  const [body, mac] = ticket.split(".");
  if (!body || !mac) return null;
  const want = createHmac("sha256", ticketKey()).update(body).digest("base64url");
  const a = Buffer.from(mac), b = Buffer.from(want);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  try {
    const t = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as Ticket;
    if (typeof t.exp !== "number" || t.exp < now || (t.t !== "ADMIN" && t.t !== "CLIENT") || typeof t.u !== "string") return null;
    return t;
  } catch {
    return null;
  }
}

export const MFA_REQUIRED = "MFA_REQUIRED";

// ---- Company policy: require MFA for every admin
const policyCache = new Map<string, { at: number; required: boolean; enrolled: boolean }>();

/**
 * Whether this admin is blocked from the console until they enrol: the
 * company has require_mfa on and the admin has no confirmed factor.
 * Cached for 30 seconds per admin; forgetMfa() clears it after a change.
 */
export async function adminNeedsEnrolment(companyId: string, adminId: string): Promise<boolean> {
  const hitc = policyCache.get(adminId);
  if (hitc && Date.now() - hitc.at < 30_000) return hitc.required && !hitc.enrolled;
  const [setting, enrolled] = await Promise.all([
    prisma.setting.findUnique({ where: { companyId_key: { companyId, key: "require_mfa" } } }),
    mfaEnabled("ADMIN", adminId),
  ]);
  const required = setting?.value === "true";
  policyCache.set(adminId, { at: Date.now(), required, enrolled });
  return required && !enrolled;
}

export function forgetMfa(adminId?: string) {
  if (adminId) policyCache.delete(adminId);
  else policyCache.clear();
}
