import type { NextAuthOptions } from "next-auth";
import CredentialsProvider from "next-auth/providers/credentials";
import bcrypt from "bcryptjs";
import { prisma } from "@/lib/prisma";
import { consumeOtp, normalisePhone } from "@/lib/guard-otp";
import { clear, clientIp, hit } from "@/lib/rate-limit";

const FIFTEEN_MIN = 15 * 60_000;

// Session lasts ~1 year and is refreshed once per active day. The JWT cookie
// is set with the same maxAge, so it survives browser/app restarts on mobile
// — the user stays signed in until they explicitly tap Sign out.
const ONE_YEAR_SECONDS = 60 * 60 * 24 * 365;
const ONE_DAY_SECONDS = 60 * 60 * 24;

/**
 * Client portal users (the security company's customers) sign in on the same
 * form. Refused when disabled or when their client is no longer active.
 * Rate limiting has already been applied by the caller.
 */
async function authorizeClientUser(email: string, password: string) {
  const cu = await prisma.clientUser.findUnique({ where: { email } });
  if (!cu || cu.disabledAt) return null;
  if (!(await bcrypt.compare(password, cu.passwordHash))) return null;
  const client = await prisma.client.findFirst({ where: { id: cu.clientId, companyId: cu.companyId, active: true }, select: { id: true } });
  if (!client) return null;
  clear(`login:email:${email}`);
  await prisma.clientUser.update({ where: { id: cu.id }, data: { lastLoginAt: new Date() } });
  return { id: cu.id, email: cu.email, name: cu.name, role: "CLIENT", companyId: cu.companyId, clientId: cu.clientId, tv: cu.tokenVersion };
}

export const authOptions: NextAuthOptions = {
  session: {
    strategy: "jwt",
    maxAge: ONE_YEAR_SECONDS,
    updateAge: ONE_DAY_SECONDS,
  },
  jwt: {
    maxAge: ONE_YEAR_SECONDS,
  },
  pages: { signIn: "/login" },
  providers: [
    CredentialsProvider({
      name: "Credentials",
      credentials: {
        email: { label: "Email", type: "email" },
        password: { label: "Password", type: "password" },
      },
      async authorize(credentials, req) {
        if (!credentials?.email || !credentials?.password) return null;
        const email = credentials.email.toLowerCase();
        // Slow down password guessing: 10 tries per account and 30 per IP
        // address every 15 minutes. NextAuth shows a failed sign-in either way.
        const ip = clientIp(req?.headers);
        if (!hit(`login:ip:${ip}`, 30, FIFTEEN_MIN).ok || !hit(`login:email:${email}`, 10, FIFTEEN_MIN).ok) return null;
        const user = await prisma.adminUser.findUnique({ where: { email } });
        if (!user) {
          // Subcontractor portal users sign in on the same form.
          const sub = await prisma.subcontractorUser.findUnique({ where: { email } });
          if (!sub) return authorizeClientUser(email, credentials.password);
          if (sub.disabledAt) return null;
          if (!(await bcrypt.compare(credentials.password, sub.passwordHash))) return null;
          const company = await prisma.subcontractor.findFirst({ where: { id: sub.subcontractorId, companyId: sub.companyId, status: { not: "SUSPENDED" } } });
          if (!company) return null;
          clear(`login:email:${email}`);
          await prisma.subcontractorUser.update({ where: { id: sub.id }, data: { lastLoginAt: new Date() } });
          return { id: sub.id, email: sub.email, name: sub.name, role: "SUBCONTRACTOR", companyId: sub.companyId, subcontractorId: sub.subcontractorId, tv: sub.tokenVersion };
        }
        if (user.disabledAt) return null;
        const ok = await bcrypt.compare(credentials.password, user.passwordHash);
        if (!ok) return null;
        // SaaS: self-serve owners confirm their email first (app/signup). The login page explains this error.
        if (!user.emailVerifiedAt) throw new Error("EMAIL_UNVERIFIED");
        clear(`login:email:${email}`);
        return {
          id: user.id,
          email: user.email,
          name: user.name,
          role: user.role,
          companyId: user.companyId,
          tv: user.tokenVersion,
        };
      },
    }),
    // Guards sign in to the mobile app (/m) with their mobile number and a
    // one-time SMS code. Their session carries role GUARD, which every admin
    // API rejects (see requireAdmin).
    CredentialsProvider({
      id: "guard-otp",
      name: "Guard",
      credentials: {
        phone: { label: "Mobile", type: "tel" },
        code: { label: "Code", type: "text" },
      },
      async authorize(credentials, req) {
        const phone = normalisePhone(credentials?.phone ?? "");
        const code = (credentials?.code ?? "").trim();
        if (!phone || !code) return null;
        // Each code also locks after 5 wrong tries (lib/guard-otp.ts).
        if (!hit(`otp-verify:ip:${clientIp(req?.headers)}`, 20, FIFTEEN_MIN).ok) return null;
        if (!(await consumeOtp(phone, code))) return null;
        const guard = await prisma.guard.findFirst({
          where: { phone, active: true },
          orderBy: { createdAt: "desc" },
        });
        if (!guard) return null;
        return {
          id: guard.id,
          email: null,
          name: `${guard.firstName} ${guard.lastName}`,
          role: "GUARD",
          companyId: guard.companyId,
        };
      },
    }),
  ],
  callbacks: {
    async jwt({ token, user, trigger, session }) {
      // A guard who works for more than one company on the same mobile number
      // can switch between them. The target must be an active guard record
      // with the same phone as the one they proved ownership of.
      if (trigger === "update" && token.role === "GUARD" && token.uid) {
        const wanted = (session as { guardId?: unknown } | undefined)?.guardId;
        if (typeof wanted === "string" && wanted !== token.uid) {
          const current = await prisma.guard.findUnique({ where: { id: token.uid } });
          const target = current
            ? await prisma.guard.findFirst({ where: { id: wanted, phone: current.phone, active: true } })
            : null;
          if (target) {
            token.uid = target.id;
            token.companyId = target.companyId;
            token.name = `${target.firstName} ${target.lastName}`;
          }
        }
      }
      if (user) {
        const u = user as { id?: string; role?: string; companyId?: string; tv?: number; subcontractorId?: string; clientId?: string };
        token.uid = u.id;
        token.role = u.role ?? "MANAGER";
        token.companyId = u.companyId;
        token.tv = u.tv ?? 0;
        token.subcontractorId = u.subcontractorId;
        token.clientId = u.clientId;
        token.signedInAt = Date.now();
      }
      return token;
    },
    async session({ session, token }) {
      if (session.user) {
        const su = session.user as { id?: string; role?: string; companyId?: string };
        su.id = token.uid as string;
        su.role = token.role as string;
        su.companyId = token.companyId as string;
        (su as { tv?: number; signedInAt?: number }).tv = (token.tv as number | undefined) ?? 0;
        (su as { subcontractorId?: string }).subcontractorId = token.subcontractorId as string | undefined;
        (su as { clientId?: string }).clientId = token.clientId as string | undefined;
        (su as { tv?: number; signedInAt?: number }).signedInAt = (token.signedInAt as number | undefined) ?? 0;
      }
      return session;
    },
  },
  secret: process.env.NEXTAUTH_SECRET,
};
