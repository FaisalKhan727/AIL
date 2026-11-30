// Field operations: shared server helpers (who is calling, which locations a
// guard may log against, company settings, images).
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { jsonError, requireAdmin, requireGuard, type AdminAuth } from "@/lib/api";
import { moduleOn } from "@/lib/server/modules";
import { requireFeature } from "@/lib/server/subscription";
import { adminActor, audit } from "@/lib/server/audit";
import type { Feature } from "@/lib/plans";

export const opIdSchemaRe = /^[A-Za-z0-9_-]{8,64}$/;

export interface FieldGuard { guardId: string; companyId: string; name: string; firstName: string; phone: string; isSupervisor: boolean; mobileSessionId?: string }

type Gate = "security" | Feature | null;

async function gateFor(companyId: string, gate: Gate): Promise<NextResponse | null> {
  if (!gate) return null;
  if (gate === "security") return (await moduleOn(companyId, "security")) ? null : NextResponse.json({ error: "This feature is switched off for your company." }, { status: 404 });
  return requireFeature(companyId, gate);
}

/** A signed-in guard (cookie or bearer), with the module or plan feature checked. */
export async function fieldGuard(gate: Gate = null): Promise<{ error: Response } | FieldGuard> {
  const auth = await requireGuard();
  if ("error" in auth) return auth;
  const g = await prisma.guard.findUnique({ where: { id: auth.guardId }, select: { firstName: true, lastName: true, phone: true, isSupervisor: true } });
  if (!g) return { error: jsonError("unauthorized", 401) };
  const refused = await gateFor(auth.companyId, gate);
  if (refused) return { error: refused };
  return { ...auth, name: `${g.firstName} ${g.lastName}`, firstName: g.firstName, phone: g.phone, isSupervisor: g.isSupervisor };
}

/** A console admin, with the module or plan feature checked. */
export async function fieldAdmin(gate: Gate = null): Promise<{ error: Response } | AdminAuth & { name: string }> {
  const auth = await requireAdmin();
  if ("error" in auth) return auth;
  const refused = await gateFor(auth.companyId, gate);
  if (refused) return { error: refused };
  return { ...auth, name: auth.session.user.name || auth.session.user.email || "Admin" };
}

export function auditAdmin(auth: AdminAuth, action: string, summary: string, target?: { type: string; id: string }, meta?: Record<string, unknown>) {
  return audit({ companyId: auth.companyId, ...adminActor(auth), action, summary, targetType: target?.type, targetId: target?.id, meta });
}

export function auditGuard(g: FieldGuard, action: string, summary: string, target?: { type: string; id: string }, meta?: Record<string, unknown>) {
  return audit({ companyId: g.companyId, actorType: "GUARD", actorId: g.guardId, actorName: g.name, action, summary, targetType: target?.type, targetId: target?.id, meta });
}

export async function settingsOf(companyId: string, keys: string[]): Promise<Record<string, string | undefined>> {
  const rows = await prisma.setting.findMany({ where: { companyId, key: { in: keys } } });
  return Object.fromEntries(rows.map((r) => [r.key, r.value]));
}

const H = 3_600_000;

export interface GuardSite { id: string; name: string; address: string; shiftId: string | null; onShift: boolean; startAt: string | null; endAt: string | null }

/**
 * Locations a guard may log against right now: where they have a published
 * shift running, or starting or ending within 12 hours. Supervisors may use
 * any active location. The current shift's location comes first.
 */
export async function guardSites(companyId: string, guardId: string, isSupervisor: boolean, now: Date = new Date()): Promise<GuardSite[]> {
  const shifts = await prisma.shift.findMany({
    where: {
      guardId, companyId, publishedAt: { not: null }, status: { notIn: ["CANCELLED", "REJECTED"] },
      startAt: { lte: new Date(now.getTime() + 12 * H) }, endAt: { gte: new Date(now.getTime() - 12 * H) },
    },
    select: { id: true, siteId: true, startAt: true, endAt: true, clockInAt: true, clockOutAt: true, site: { select: { id: true, name: true, address: true, active: true } } },
    orderBy: { startAt: "asc" },
  });
  const out = new Map<string, GuardSite>();
  const onShiftFirst = [...shifts].sort((a, b) => Number(Boolean(b.clockInAt && !b.clockOutAt)) - Number(Boolean(a.clockInAt && !a.clockOutAt)));
  for (const s of onShiftFirst) {
    if (out.has(s.siteId)) continue;
    out.set(s.siteId, { id: s.site.id, name: s.site.name, address: s.site.address, shiftId: s.id, onShift: Boolean(s.clockInAt && !s.clockOutAt), startAt: s.startAt.toISOString(), endAt: s.endAt.toISOString() });
  }
  if (isSupervisor) {
    const all = await prisma.site.findMany({ where: { companyId, active: true }, select: { id: true, name: true, address: true }, orderBy: { name: "asc" }, take: 500 });
    for (const s of all) if (!out.has(s.id)) out.set(s.id, { ...s, shiftId: null, onShift: false, startAt: null, endAt: null });
  }
  return [...out.values()];
}

/** The location when the guard may use it, else a 404 response. */
export async function guardSite(g: FieldGuard, siteId: string): Promise<{ error: Response } | GuardSite> {
  const sites = await guardSites(g.companyId, g.guardId, g.isSupervisor);
  const s = sites.find((x) => x.id === siteId);
  if (!s) return { error: jsonError("You aren't rostered at that location right now.", 404) };
  return s;
}

/** The company's location (any status), or null. */
export const companySite = (companyId: string, siteId: string) =>
  prisma.site.findFirst({ where: { id: siteId, companyId }, select: { id: true, name: true, address: true, clientId: true } });

const IMG = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/;

/** Decode a JPEG/PNG/WebP data URL (at most 2 MB), checking the bytes match the declared type. */
export function decodeImage(dataUrl: string, only?: string): { mime: string; data: Buffer } | null {
  const m = IMG.exec(dataUrl);
  if (!m || (only && m[1] !== only)) return null;
  const data = Buffer.from(m[2], "base64");
  if (!data.length || data.length > 2_000_000) return null;
  const sig = data.subarray(0, 12);
  const ok =
    (m[1] === "image/png" && sig[0] === 0x89 && sig[1] === 0x50 && sig[2] === 0x4e && sig[3] === 0x47) ||
    (m[1] === "image/jpeg" && sig[0] === 0xff && sig[1] === 0xd8) ||
    (m[1] === "image/webp" && sig.subarray(0, 4).toString("ascii") === "RIFF" && sig.subarray(8, 12).toString("ascii") === "WEBP");
  return ok ? { mime: m[1], data } : null;
}

/** Everyone in the console who should hear about a safety alert. */
export async function managerIds(companyId: string): Promise<string[]> {
  const rows = await prisma.adminUser.findMany({ where: { companyId, disabledAt: null }, select: { id: true } });
  return rows.map((r) => r.id);
}

export function imageResponse(mime: string, data: Buffer | Uint8Array) {
  return new NextResponse(Buffer.from(data), { headers: { "content-type": mime, "cache-control": "private, max-age=300", "x-content-type-options": "nosniff", "content-disposition": "inline" } });
}
