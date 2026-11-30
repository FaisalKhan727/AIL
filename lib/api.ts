import { NextResponse } from "next/server";
import type { Session } from "next-auth";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { headers } from "next/headers";
import { authenticateToken, parseBearer } from "@/lib/mobile/session";
import { consoleWriteLock } from "@/lib/server/subscription";
import { adminNeedsEnrolment } from "@/lib/server/mfa";

export interface AdminAuth {
  session: Session;
  userId: string;
  companyId: string;
  role: string;
}

export async function requireAdmin(): Promise<{ error: NextResponse } | AdminAuth> {
  const auth = await requireSignedInAdmin();
  if ("error" in auth) return auth;
  const mfa = await mfaPolicyBlock(auth);
  if (mfa) return { error: mfa };
  return auth;
}

// ---- Platform: two-step sign-in policy (lib/server/mfa.ts)
/** 403 while the company requires MFA and this admin hasn't set it up; the console sends them to /mfa-setup. */
async function mfaPolicyBlock(auth: AdminAuth): Promise<NextResponse | null> {
  if (!(await adminNeedsEnrolment(auth.companyId, auth.userId))) return null;
  return NextResponse.json({ error: "Your company requires two-step sign-in. Set it up to continue.", code: "mfa_enrolment_required" }, { status: 403 });
}

/**
 * A signed-in admin, without the two-step policy check: only for the
 * endpoints an admin needs in order to enrol (/api/account/mfa).
 */
export async function requireSignedInAdmin(): Promise<{ error: NextResponse } | AdminAuth> {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id || !session.user.companyId) {
    return { error: NextResponse.json({ error: "unauthorized" }, { status: 401 }) };
  }
  // Guard-app and portal sessions share the NextAuth cookie but must never
  // reach an admin endpoint.
  if (session.user.role === "GUARD" || session.user.role === "CLIENT") {
    return { error: NextResponse.json({ error: "forbidden" }, { status: 403 }) };
  }
  const admin = await currentAdmin(session);
  if (!admin) return { error: NextResponse.json({ error: "Your session has ended. Sign in again." }, { status: 401 }) };
  // SaaS: lapsed subscriptions make the console read-only (lib/server/subscription.ts).
  const locked = await consoleWriteLock(admin.companyId);
  if (locked) return { error: locked };
  return {
    session,
    userId: admin.id,
    companyId: admin.companyId,
    role: admin.role,
  };
}

/** Admin sessions end after this long, however active, so a lost laptop doesn't stay signed in. */
export const ADMIN_SESSION_MAX_MS = 7 * 24 * 3_600_000;
const adminCache = new Map<string, { at: number; row: { id: string; companyId: string; role: string; disabledAt: Date | null; tokenVersion: number } | null }>();

/**
 * The admin behind a session, re-checked against the database (cached for 30
 * seconds): refused when disabled, when the password was reset or the role
 * changed since sign-in (tokenVersion), or after ADMIN_SESSION_MAX_MS. The
 * role comes from the database, not the cookie.
 */
export async function currentAdmin(session: Session) {
  const u = session.user as { id?: string; companyId?: string; tv?: number; signedInAt?: number };
  if (!u.id) return null;
  if (u.signedInAt && Date.now() - u.signedInAt > ADMIN_SESSION_MAX_MS) return null;
  let hit = adminCache.get(u.id);
  if (!hit || Date.now() - hit.at > 30_000) {
    const row = await prisma.adminUser.findUnique({ where: { id: u.id }, select: { id: true, companyId: true, role: true, disabledAt: true, tokenVersion: true } });
    hit = { at: Date.now(), row };
    adminCache.set(u.id, hit);
  }
  const row = hit.row;
  if (!row || row.disabledAt || row.companyId !== u.companyId || row.tokenVersion !== (u.tv ?? 0)) return null;
  return row;
}

/** Drop the cached copy after changing an admin, so the change applies at once on this server. */
export function forgetAdmin(id: string) {
  adminCache.delete(id);
}

export interface SubAuth { userId: string; companyId: string; subcontractorId: string; name: string }

/**
 * Subcontractor portal routes: a signed-in subcontractor user, re-checked
 * against the database (disabled, password reset, or their company
 * suspended ends the session). Everything they see is limited to
 * subcontractorId.
 */
export async function requireSubcontractor(): Promise<{ error: NextResponse } | SubAuth> {
  const session = await getServerSession(authOptions);
  const u = session?.user as { id?: string; role?: string; companyId?: string; tv?: number; subcontractorId?: string } | undefined;
  if (!u?.id || u.role !== "SUBCONTRACTOR") return { error: NextResponse.json({ error: "unauthorized" }, { status: 401 }) };
  const row = await prisma.subcontractorUser.findUnique({ where: { id: u.id } });
  if (!row || row.disabledAt || row.tokenVersion !== (u.tv ?? 0) || row.companyId !== u.companyId || row.subcontractorId !== u.subcontractorId) {
    return { error: NextResponse.json({ error: "Your session has ended. Sign in again." }, { status: 401 }) };
  }
  const company = await prisma.subcontractor.findFirst({ where: { id: row.subcontractorId, companyId: row.companyId, status: { not: "SUSPENDED" } }, select: { id: true } });
  if (!company) return { error: NextResponse.json({ error: "Portal access for your company is suspended." }, { status: 403 }) };
  return { userId: row.id, companyId: row.companyId, subcontractorId: row.subcontractorId, name: row.name };
}

export interface ClientAuth { userId: string; companyId: string; clientId: string; name: string }

type ClientCheck = { ok: true; auth: ClientAuth } | { ok: false; status: 401 | 403; message: string };

/**
 * The client portal user behind a session, re-checked against the database on
 * every request: refused when disabled, after a password reset (tokenVersion),
 * or once their client is made inactive or deleted. Admin, guard and
 * subcontractor sessions are refused.
 */
export async function currentClient(session: Session | null): Promise<ClientCheck> {
  const u = session?.user as { id?: string; role?: string; companyId?: string; tv?: number; clientId?: string; signedInAt?: number } | undefined;
  if (!u?.id || u.role !== "CLIENT" || !u.clientId) return { ok: false, status: 401, message: "unauthorized" };
  // Client users sign in less often than staff; still, sessions end after 30 days.
  if (u.signedInAt && Date.now() - u.signedInAt > 30 * 86_400_000) return { ok: false, status: 401, message: "Your session has ended. Sign in again." };
  const row = await prisma.clientUser.findUnique({ where: { id: u.id } });
  if (!row || row.disabledAt || row.tokenVersion !== (u.tv ?? 0) || row.companyId !== u.companyId || row.clientId !== u.clientId) {
    return { ok: false, status: 401, message: "Your session has ended. Sign in again." };
  }
  const client = await prisma.client.findFirst({ where: { id: row.clientId, companyId: row.companyId, active: true }, select: { id: true } });
  if (!client) return { ok: false, status: 403, message: "Portal access for your organisation is turned off." };
  return { ok: true, auth: { userId: row.id, companyId: row.companyId, clientId: row.clientId, name: row.name } };
}

/**
 * Client portal routes (/api/client/*). Everything a client user sees must be
 * scoped by both companyId and clientId from here, never from the request.
 */
export async function requireClient(): Promise<{ error: NextResponse } | ClientAuth> {
  const r = await currentClient(await getServerSession(authOptions));
  if (!r.ok) return { error: NextResponse.json({ error: r.message }, { status: r.status }) };
  return r.auth;
}

/** For routes only an owner may use. */
export async function requireOwner(): Promise<{ error: NextResponse } | AdminAuth> {
  const auth = await requireAdmin();
  if ("error" in auth) return auth;
  if (auth.role !== "OWNER") return { error: NextResponse.json({ error: "Only an owner can do this." }, { status: 403 }) };
  return auth;
}

export interface GuardAuth {
  guardId: string;
  companyId: string;
  /** Set when signed in with a native-app bearer token (lib/mobile/session.ts). */
  mobileSessionId?: string;
}

/**
 * Guard-app endpoints: a signed-in guard whose record is still active,
 * either the web app's cookie session or a native app's
 * `Authorization: Bearer` token.
 */
export async function requireGuard(): Promise<{ error: NextResponse } | GuardAuth> {
  const bearer = await guardFromBearer();
  if (bearer) return bearer;
  const session = await getServerSession(authOptions);
  if (!session?.user?.id || session.user.role !== "GUARD") {
    return { error: NextResponse.json({ error: "unauthorized" }, { status: 401 }) };
  }
  const guard = await prisma.guard.findFirst({
    where: { id: session.user.id, companyId: session.user.companyId, active: true },
    select: { id: true, companyId: true },
  });
  if (!guard) return { error: NextResponse.json({ error: "unauthorized" }, { status: 401 }) };
  return { guardId: guard.id, companyId: guard.companyId };
}

// ---- Native-app bearer tokens (messaging and mobile)
/** null when the request carries no bearer token; otherwise the guard, or a 401. */
async function guardFromBearer(): Promise<{ error: NextResponse } | GuardAuth | null> {
  const token = parseBearer(headers().get("authorization"));
  if (token === null) return null;
  const refused = { error: NextResponse.json({ error: "unauthorized" }, { status: 401, headers: { "www-authenticate": "Bearer" } }) };
  if (token === "invalid") return refused;
  const s = await authenticateToken(token);
  if (!s?.guardId) return refused;
  const guard = await prisma.guard.findFirst({ where: { id: s.guardId, companyId: s.companyId, active: true }, select: { id: true, companyId: true } });
  if (!guard) return refused;
  return { guardId: guard.id, companyId: guard.companyId, mobileSessionId: s.id };
}

export function jsonError(message: string, status = 400, extra?: unknown) {
  return NextResponse.json({ error: message, details: extra }, { status });
}
