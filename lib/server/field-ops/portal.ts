// What the client portal shows from field operations: the occurrence book
// (unless the company turns it off) and the visitor log (only when turned on).
import { prisma } from "@/lib/prisma";
import { moduleOn } from "@/lib/server/modules";
import { settingsOf } from "@/lib/server/field-ops/common";
import { PORTAL_DAR_KEY, PORTAL_VISITORS_KEY } from "@/lib/field-ops/registers";

export async function portalFieldOps(companyId: string): Promise<{ activityLog: boolean; visitorLog: boolean }> {
  if (!(await moduleOn(companyId, "security"))) return { activityLog: false, visitorLog: false };
  const v = await settingsOf(companyId, [PORTAL_DAR_KEY, PORTAL_VISITORS_KEY]);
  return { activityLog: v[PORTAL_DAR_KEY] !== "false", visitorLog: v[PORTAL_VISITORS_KEY] === "true" };
}

/** Author as a client sees it: the guard's name only when the company shows names. */
export function portalAuthor(e: { guardId: string | null; adminUserId: string | null; authorName: string }, showNames: boolean): string {
  if (showNames) return e.authorName;
  return e.guardId ? "Guard" : "Office";
}

export async function clientEntryPhoto(companyId: string, siteIds: string[], entryId: string) {
  return prisma.occurrencePhoto.findFirst({ where: { entryId, entry: { companyId, siteId: { in: siteIds }, clientVisible: true } } });
}
