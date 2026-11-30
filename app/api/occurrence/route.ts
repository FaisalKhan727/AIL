import { NextResponse } from "next/server";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { jsonError } from "@/lib/api";
import { auditAdmin, companySite, fieldAdmin } from "@/lib/server/field-ops/common";
import { addOccurrence, occurrenceSchema, occurrenceSelect, serialiseEntry } from "@/lib/server/field-ops/registers";
import { OCCURRENCE_CATEGORIES } from "@/lib/field-ops/registers";
import { companyTz } from "@/lib/server/inspections";
import { localMidnight } from "@/lib/server/client-portal";

const YMD = /^\d{4}-\d{2}-\d{2}$/;

/**
 * The occurrence book across locations: filter by location, local dates,
 * category, text and review state. Newest first, up to 500 entries.
 */
export async function GET(req: Request) {
  const auth = await fieldAdmin("security");
  if ("error" in auth) return auth.error;
  const q = new URL(req.url).searchParams;
  const tz = await companyTz(auth.companyId);
  const where: Prisma.OccurrenceEntryWhereInput = { companyId: auth.companyId };
  const site = q.get("siteId");
  if (site) where.siteId = site;
  const cat = q.get("category");
  if (cat && (OCCURRENCE_CATEGORIES as readonly string[]).includes(cat)) where.category = cat;
  const from = q.get("from"), to = q.get("to");
  if ((from && YMD.test(from)) || (to && YMD.test(to))) {
    where.occurredAt = {
      ...(from && YMD.test(from) ? { gte: localMidnight(from, tz) } : {}),
      ...(to && YMD.test(to) ? { lt: new Date(localMidnight(to, tz).getTime() + 86_400_000) } : {}),
    };
  }
  if (q.get("review") === "pending") where.reviewedAt = null;
  const text = q.get("q")?.trim();
  if (text) where.OR = [{ text: { contains: text, mode: "insensitive" } }, { authorName: { contains: text, mode: "insensitive" } }];
  const rows = await prisma.occurrenceEntry.findMany({ where, select: occurrenceSelect, orderBy: { occurredAt: "desc" }, take: 500 });
  const sites = new Map((await prisma.site.findMany({ where: { companyId: auth.companyId, id: { in: [...new Set(rows.map((r) => r.siteId))] } }, select: { id: true, name: true } })).map((s) => [s.id, s.name]));
  return NextResponse.json({ entries: rows.map((r) => ({ ...serialiseEntry(r), siteName: sites.get(r.siteId) ?? "" })) });
}

/** An entry written from the office (e.g. a phone report from a guard). */
export async function POST(req: Request) {
  const auth = await fieldAdmin("security");
  if ("error" in auth) return auth.error;
  const parsed = occurrenceSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return jsonError(parsed.error.issues[0]?.message || "That entry couldn't be read.", 400);
  if (!(await companySite(auth.companyId, parsed.data.siteId))) return jsonError("Location not found", 404);
  const r = await addOccurrence(auth.companyId, { kind: "admin", id: auth.userId, name: auth.name }, parsed.data);
  if (!r.ok) return jsonError(r.message, r.status);
  await auditAdmin(auth, "occurrence.created", `${auth.name} added an occurrence book entry`, { type: "occurrence", id: r.id });
  return NextResponse.json(r, { status: 201 });
}
