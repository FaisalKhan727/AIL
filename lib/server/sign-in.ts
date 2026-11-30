// Pieces of the password sign-in (lib/auth.ts) that deal with the second
// factor and the audit trail, kept out of the NextAuth config.
import { prisma } from "@/lib/prisma";
import { audit, type ActorType } from "@/lib/server/audit";
import { issueTicket, mfaEnabled, MFA_REQUIRED, readTicket, verifySecondFactor, type MfaUserType } from "@/lib/server/mfa";

type Headers_ = Record<string, string | string[] | undefined> | Headers | undefined;

export interface SignedInUser {
  id: string;
  email: string | null;
  name: string;
  role: string;
  companyId: string;
  tv: number;
  clientId?: string;
  subcontractorId?: string;
}

const PREFIX: Record<string, string> = { ADMIN: "admin", CLIENT: "client", SUBCONTRACTOR: "subcontractor" };
const actorType = (role: string): ActorType => (role === "CLIENT" ? "CLIENT" : role === "SUBCONTRACTOR" ? "SUBCONTRACTOR" : "ADMIN");
const mfaType = (role: string): MfaUserType | null => (role === "CLIENT" ? "CLIENT" : role === "OWNER" || role === "MANAGER" ? "ADMIN" : null);

/** Record a refused password sign-in against the account's company (unknown emails have none, so aren't recorded). */
export async function loginFailed(email: string, reason: string, headers: Headers_) {
  const [a, s, c] = await Promise.all([
    prisma.adminUser.findUnique({ where: { email }, select: { id: true, name: true, companyId: true } }),
    prisma.subcontractorUser.findUnique({ where: { email }, select: { id: true, name: true, companyId: true } }),
    prisma.clientUser.findUnique({ where: { email }, select: { id: true, name: true, companyId: true } }),
  ]).catch(() => [null, null, null]);
  const who = a ? { row: a, type: "ADMIN" } : s ? { row: s, type: "SUBCONTRACTOR" } : c ? { row: c, type: "CLIENT" } : null;
  if (!who) return;
  await audit({
    companyId: who.row.companyId, actorType: who.type as ActorType, actorId: who.row.id, actorName: who.row.name,
    action: `${PREFIX[who.type]}.login_failed`, targetType: who.type, targetId: who.row.id,
    summary: `Sign-in refused for ${email} (${reason})`, meta: { reason }, headers: headers as Headers,
  });
}

async function loginSucceeded(u: SignedInUser, headers: Headers_, method: string) {
  await audit({
    companyId: u.companyId, actorType: actorType(u.role), actorId: u.id, actorName: u.name,
    action: `${PREFIX[actorType(u.role)]}.login`, targetType: actorType(u.role), targetId: u.id,
    summary: `${u.name} signed in${method === "password" ? "" : ` with ${method === "recovery" ? "a recovery code" : "an authenticator code"}`}`,
    meta: { method }, headers: headers as Headers,
  });
}

/**
 * The password was right. With MFA on, no session yet: throw MFA_REQUIRED
 * with a ticket the login page sends back with the code. Otherwise this is
 * the signed-in user.
 */
export async function passwordAccepted(u: SignedInUser, headers: Headers_): Promise<SignedInUser> {
  const type = mfaType(u.role);
  if (type && (await mfaEnabled(type, u.id))) {
    throw new Error(`${MFA_REQUIRED}:${issueTicket(type, u.id, u.tv)}`);
  }
  await loginSucceeded(u, headers, "password");
  return u;
}

async function loadUser(type: MfaUserType, id: string): Promise<SignedInUser | null> {
  if (type === "ADMIN") {
    const a = await prisma.adminUser.findUnique({ where: { id } });
    if (!a || a.disabledAt) return null;
    return { id: a.id, email: a.email, name: a.name, role: a.role, companyId: a.companyId, tv: a.tokenVersion };
  }
  const cu = await prisma.clientUser.findUnique({ where: { id } });
  if (!cu || cu.disabledAt) return null;
  const client = await prisma.client.findFirst({ where: { id: cu.clientId, companyId: cu.companyId, active: true }, select: { id: true } });
  if (!client) return null;
  return { id: cu.id, email: cu.email, name: cu.name, role: "CLIENT", companyId: cu.companyId, clientId: cu.clientId, tv: cu.tokenVersion };
}

/**
 * Second step: the ticket from the first step plus a code. Returns the user
 * (the session is issued), null for a wrong code, or throws
 * MFA_RATE_LIMITED / MFA_EXPIRED so the page can say what happened.
 */
export async function completeMfa(ticket: string, code: string, headers: Headers_): Promise<SignedInUser | null> {
  const t = readTicket(ticket);
  if (!t) throw new Error("MFA_EXPIRED");
  const u = await loadUser(t.t, t.u);
  // A password reset or disable since the first step voids the ticket.
  if (!u || u.tv !== t.tv) throw new Error("MFA_EXPIRED");
  const r = await verifySecondFactor(t.t, u.id, code);
  const prefix = PREFIX[actorType(u.role)];
  if (!r.ok) {
    await audit({
      companyId: u.companyId, actorType: actorType(u.role), actorId: u.id, actorName: u.name,
      action: `${prefix}.mfa_failed`, targetType: actorType(u.role), targetId: u.id,
      summary: r.reason === "rate_limited" ? `Too many wrong sign-in codes for ${u.email}` : `Wrong sign-in code for ${u.email}`,
      meta: { reason: r.reason }, headers: headers as Headers,
    });
    if (r.reason === "rate_limited") throw new Error("MFA_RATE_LIMITED");
    return null;
  }
  if (r.method === "recovery") {
    await audit({
      companyId: u.companyId, actorType: actorType(u.role), actorId: u.id, actorName: u.name,
      action: `${prefix}.mfa_recovery_used`, targetType: actorType(u.role), targetId: u.id,
      summary: `${u.name} used a recovery code (${r.recoveryLeft} left)`, meta: { left: r.recoveryLeft }, headers: headers as Headers,
    });
  }
  await loginSucceeded(u, headers, r.method);
  return u;
}
