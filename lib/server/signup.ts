// Self-serve sign-up: a new company, its owner, default settings and a
// trial subscription, plus the email verification that unlocks sign-in.
import { createHash, randomBytes } from "crypto";
import bcrypt from "bcryptjs";
import { prisma } from "@/lib/prisma";
import { sendEmail } from "@/lib/email";
import { TRIAL_DAYS, TRIAL_PLAN } from "@/lib/plans";
import { PROFILE_KEYS } from "@/lib/billing";
import { VERIFY_TTL_MS, slugFor, type SignupInput } from "@/lib/signup";
import { ONBOARDING_ACTIVE_KEY } from "@/lib/server/onboarding";

const hash = (token: string) => createHash("sha256").update(token).digest("hex");
const baseUrl = () => (process.env.PUBLIC_BASE_URL || process.env.NEXTAUTH_URL || "").replace(/\/+$/, "");

/** Is this email already a sign-in of any kind (admin, subcontractor or client portal)? */
export async function emailTaken(email: string): Promise<boolean> {
  const e = email.toLowerCase();
  const [a, s, c] = await Promise.all([
    prisma.adminUser.findUnique({ where: { email: e }, select: { id: true } }),
    prisma.subcontractorUser.findUnique({ where: { email: e }, select: { id: true } }),
    prisma.clientUser.findUnique({ where: { email: e }, select: { id: true } }),
  ]);
  return Boolean(a || s || c);
}

export async function createSignup(d: SignupInput) {
  const passwordHash = await bcrypt.hash(d.password, 10);
  const now = new Date();
  const { company, admin } = await prisma.$transaction(async (tx) => {
    const company = await tx.company.create({
      data: { name: d.companyName, slug: slugFor(d.companyName, randomBytes(3).toString("hex")) },
    });
    const admin = await tx.adminUser.create({
      data: { companyId: company.id, email: d.email, name: d.ownerName, passwordHash, role: "OWNER", emailVerifiedAt: null },
    });
    const settings: Record<string, string> = {
      company_name: d.companyName,
      [PROFILE_KEYS.abn]: d.abn.replace(/\s/g, ""),
      [PROFILE_KEYS.email]: d.email,
      timezone: d.timezone,
      home_state: d.state,
      module_security: "true",
      [ONBOARDING_ACTIVE_KEY]: "true",
    };
    await tx.setting.createMany({ data: Object.entries(settings).map(([key, value]) => ({ companyId: company.id, key, value })) });
    await tx.subscription.create({
      data: { companyId: company.id, plan: TRIAL_PLAN, status: "TRIALING", trialEndsAt: new Date(now.getTime() + TRIAL_DAYS * 86_400_000) },
    });
    return { company, admin };
  });
  const link = await sendVerification(admin.id);
  return { companyId: company.id, adminId: admin.id, link };
}

/** Emails a fresh verification link (older unused links stop working). Returns the link. */
export async function sendVerification(adminUserId: string): Promise<string> {
  const admin = await prisma.adminUser.findUniqueOrThrow({ where: { id: adminUserId }, include: { company: { select: { name: true } } } });
  const token = randomBytes(32).toString("base64url");
  await prisma.$transaction([
    prisma.emailVerification.updateMany({ where: { adminUserId, usedAt: null }, data: { usedAt: new Date() } }),
    prisma.emailVerification.create({ data: { adminUserId, tokenHash: hash(token), expiresAt: new Date(Date.now() + VERIFY_TTL_MS) } }),
  ]);
  const link = `${baseUrl()}/signup/verify?token=${token}`;
  const log = await sendEmail({
    companyId: admin.companyId,
    to: admin.email,
    subject: `Confirm your email for ${admin.company.name} on Vigilo`,
    text: `Hi ${admin.name},\n\nConfirm your email address to finish setting up ${admin.company.name} on Vigilo. The link works for 48 hours.\n\nIf you didn't sign up, ignore this email.`,
    link,
  });
  // Like SMS_MODE=mock: without a provider the link is only in EmailLog (and the dev console).
  if (log.status === "NOT_CONFIGURED" && process.env.NODE_ENV !== "production") console.info(`[signup] email not configured; verification link for ${admin.email}: ${link}`);
  return link;
}

export type VerifyResult = { ok: true; email: string } | { ok: false; reason: "invalid" | "expired" | "used" };

export async function verifyEmail(token: string): Promise<VerifyResult> {
  if (!/^[A-Za-z0-9_-]{20,100}$/.test(token)) return { ok: false, reason: "invalid" };
  const row = await prisma.emailVerification.findUnique({ where: { tokenHash: hash(token) }, include: { adminUser: { select: { email: true, emailVerifiedAt: true } } } });
  if (!row) return { ok: false, reason: "invalid" };
  if (row.usedAt) return row.adminUser.emailVerifiedAt ? { ok: true, email: row.adminUser.email } : { ok: false, reason: "used" };
  if (row.expiresAt < new Date()) return { ok: false, reason: "expired" };
  const claimed = await prisma.emailVerification.updateMany({ where: { id: row.id, usedAt: null }, data: { usedAt: new Date() } });
  if (claimed.count === 1) await prisma.adminUser.update({ where: { id: row.adminUserId }, data: { emailVerifiedAt: new Date() } });
  return { ok: true, email: row.adminUser.email };
}
