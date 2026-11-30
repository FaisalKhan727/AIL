import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { jsonError } from "@/lib/api";
import { fieldGuard, guardSite } from "@/lib/server/field-ops/common";
import { addOccurrence, occurrenceSchema, occurrenceSelect, serialiseEntry } from "@/lib/server/field-ops/registers";
import { HANDOVER_WINDOW_MS, handoverFor } from "@/lib/field-ops/registers";

// The occurrence book for one location: the last 24 hours of entries and the
// handover notes left for this guard by the previous shift.
export async function GET(req: Request) {
  const g = await fieldGuard("security");
  if ("error" in g) return g.error;
  const siteId = new URL(req.url).searchParams.get("siteId") ?? "";
  const site = await guardSite(g, siteId);
  if ("error" in site) return site.error;
  const now = new Date();
  const rows = await prisma.occurrenceEntry.findMany({
    where: { companyId: g.companyId, siteId, occurredAt: { gte: new Date(now.getTime() - HANDOVER_WINDOW_MS) } },
    select: occurrenceSelect,
    orderBy: { occurredAt: "desc" },
    take: 200,
  });
  const entries = rows.map(serialiseEntry);
  return NextResponse.json({
    site: { id: site.id, name: site.name },
    entries,
    handover: handoverFor(rows, g.guardId, now).map(serialiseEntry),
  });
}

/** Add an entry (live, or replayed from the phone's queue with its op id). */
export async function POST(req: Request) {
  const g = await fieldGuard("security");
  if ("error" in g) return g.error;
  const body = await req.json().catch(() => null);
  const parsed = occurrenceSchema.safeParse(body);
  if (!parsed.success) return jsonError(parsed.error.issues[0]?.message || "That entry couldn't be read.", 400);
  const site = await guardSite(g, parsed.data.siteId);
  if ("error" in site) return site.error;
  const r = await addOccurrence(g.companyId, { kind: "guard", id: g.guardId, name: g.name, shiftId: site.shiftId, offline: body?.offline === true }, { ...parsed.data, clientVisible: true });
  if (!r.ok) return jsonError(r.message, r.status);
  return NextResponse.json(r, { status: r.duplicate ? 200 : 201 });
}
