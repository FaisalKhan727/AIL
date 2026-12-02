// Data access shared by the client portal routes (/api/client/*). Every
// query starts from the signed-in client user's companyId and clientId
// (lib/api.ts requireClient), never from anything in the request.

import { NextResponse } from "next/server";
import { formatInTimeZone, fromZonedTime } from "date-fns-tz";
import { prisma } from "@/lib/prisma";
import { APP_TZ } from "@/lib/date";
import { SHOW_NAMES_KEY } from "@/lib/client-portal";
import { SECTIONS_KEY, SHOW_LICENCE_NUMBERS_KEY, clientSectionsKey, effectiveSections, type PortalSection } from "@/lib/client-timesheets";
import { requireClient, type ClientAuth } from "@/lib/api";
import { log } from "@/lib/log";

export interface PortalScope {
  companyId: string;
  clientId: string;
  tz: string;
  showNames: boolean;
  companyName: string;
  client: { id: string; name: string; slaAlarmMins: number; slaPatrolPct: number };
  sites: { id: string; name: string; address: string; active: boolean }[];
  siteIds: string[];
  /** Portal sections this client sees (Settings → Client portal, or the client's own override). */
  sections: PortalSection[];
  showLicenceNumbers: boolean;
}

/** The client's own locations and the company settings the portal needs. */
export async function portalScope(auth: ClientAuth): Promise<PortalScope> {
  const [client, sites, settings] = await Promise.all([
    prisma.client.findFirst({ where: { id: auth.clientId, companyId: auth.companyId }, select: { id: true, name: true, slaAlarmMins: true, slaPatrolPct: true } }),
    prisma.site.findMany({ where: { companyId: auth.companyId, clientId: auth.clientId }, select: { id: true, name: true, address: true, active: true }, orderBy: [{ active: "desc" }, { name: "asc" }] }),
    prisma.setting.findMany({ where: { companyId: auth.companyId, key: { in: ["timezone", "company_name", SHOW_NAMES_KEY, SHOW_LICENCE_NUMBERS_KEY, SECTIONS_KEY, clientSectionsKey(auth.clientId)] } } }),
  ]);
  const v = Object.fromEntries(settings.map((s) => [s.key, s.value]));
  return {
    companyId: auth.companyId,
    clientId: auth.clientId,
    tz: v.timezone || APP_TZ,
    showNames: v[SHOW_NAMES_KEY] === "true",
    companyName: v.company_name || process.env.COMPANY_NAME || "Vigilo",
    client: client ?? { id: auth.clientId, name: "", slaAlarmMins: 15, slaPatrolPct: 95 },
    sites,
    siteIds: sites.map((s) => s.id),
    sections: effectiveSections(v[SECTIONS_KEY], v[clientSectionsKey(auth.clientId)]),
    showLicenceNumbers: v[SHOW_LICENCE_NUMBERS_KEY] === "true",
  };
}

/** The portal sections a client user may see. */
export async function clientSections(auth: Pick<ClientAuth, "companyId" | "clientId">): Promise<PortalSection[]> {
  const rows = await prisma.setting.findMany({ where: { companyId: auth.companyId, key: { in: [SECTIONS_KEY, clientSectionsKey(auth.clientId)] } }, select: { key: true, value: true } });
  const v = Object.fromEntries(rows.map((r) => [r.key, r.value]));
  return effectiveSections(v[SECTIONS_KEY], v[clientSectionsKey(auth.clientId)]);
}

/**
 * requireClient for a route that belongs to a portal section: a section the
 * company has hidden answers 404, as if it didn't exist.
 */
export async function requireClientSection(section: PortalSection): Promise<{ error: NextResponse } | ClientAuth> {
  const auth = await requireClient();
  if ("error" in auth) return auth;
  if (!(await clientSections(auth)).includes(section)) return { error: NextResponse.json({ error: "not found" }, { status: 404 }) };
  return auth;
}

/** Future shifts a client may see: ones on a roster that has been published (or sent individually). */
export const publishedShift = { OR: [{ publishedAt: { not: null } }, { roster: { status: { not: "DRAFT" } } }] };

/** A local "yyyy-MM-dd" from the query string, or the fallback. */
export function dayParam(v: string | null, fallback: string): string {
  return v && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v)) ? v : fallback;
}

/** UTC instant of local midnight at the start of a "yyyy-MM-dd" day. */
export const localMidnight = (day: string, tz: string) => fromZonedTime(`${day}T00:00:00`, tz);

export const addDayKey = (day: string, n: number) => new Date(Date.parse(`${day}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

export const todayKey = (tz: string, now = new Date()) => formatInTimeZone(now, tz, "yyyy-MM-dd");

/** Guards (by id) holding a verified security credential that hasn't expired. */
export async function verifiedGuards(companyId: string, guardIds: string[], now = new Date()): Promise<Set<string>> {
  if (!guardIds.length) return new Set();
  const rows = await prisma.licence.findMany({
    where: { companyId, guardId: { in: guardIds }, verification: "VERIFIED", OR: [{ expiryDate: null }, { expiryDate: { gt: now } }] },
    select: { guardId: true },
  });
  return new Set(rows.map((r) => r.guardId));
}

/** Clients never see internal error text: log it and say something useful. */
export async function guarded(fn: () => Promise<Response>): Promise<Response> {
  try {
    return await fn();
  } catch (e) {
    log.error("client-portal", { err: e });
    return NextResponse.json({ error: "Something went wrong. Try again, or contact us if it keeps happening." }, { status: 500 });
  }
}
