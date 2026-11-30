// Reading the audit log (owner-only Audit log page and its CSV export).
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { decodeCursor, encodeCursor } from "@/lib/platform/api-keys";

export interface AuditFilter { actor?: string | null; action?: string | null; from?: string | null; to?: string | null; actorType?: string | null }

/** Filters from the query string; errors are messages for a 400. */
export function auditWhere(companyId: string, f: AuditFilter): Prisma.AuditEventWhereInput | { error: string } {
  const where: Prisma.AuditEventWhereInput = { companyId };
  if (f.action) {
    if (!/^[a-z0-9_.]{1,80}$/.test(f.action)) return { error: "Action filter is letters, digits, dots and underscores, e.g. admin. or admin.login" };
    where.action = { startsWith: f.action };
  }
  if (f.actor) {
    const a = f.actor.trim().slice(0, 100);
    where.OR = [{ actorId: a }, { actorName: { contains: a, mode: "insensitive" } }];
  }
  if (f.actorType) where.actorType = f.actorType;
  const range: { gte?: Date; lt?: Date } = {};
  if (f.from) {
    const d = new Date(f.from);
    if (Number.isNaN(d.getTime())) return { error: "From isn't a date." };
    range.gte = d;
  }
  if (f.to) {
    // A plain date means the whole of that day.
    const d = new Date(/^\d{4}-\d{2}-\d{2}$/.test(f.to) ? `${f.to}T23:59:59.999Z` : f.to);
    if (Number.isNaN(d.getTime())) return { error: "To isn't a date." };
    range.lt = new Date(d.getTime() + 1);
  }
  if (range.gte || range.lt) where.at = range;
  return where;
}

export async function auditPage(where: Prisma.AuditEventWhereInput, cursor: string | null, limit: number) {
  const after = decodeCursor(cursor);
  const keyset: Prisma.AuditEventWhereInput = after && after.length === 2
    ? { OR: [{ at: { lt: new Date(String(after[0])) } }, { at: new Date(String(after[0])), id: { lt: String(after[1]) } }] }
    : {};
  const rows = await prisma.auditEvent.findMany({
    where: { AND: [where, keyset] },
    orderBy: [{ at: "desc" }, { id: "desc" }],
    take: limit + 1,
  });
  const page = rows.slice(0, limit);
  const last = page[page.length - 1];
  return { events: page, nextCursor: rows.length > limit && last ? encodeCursor([last.at.toISOString(), last.id]) : null };
}

const csvCell = (v: unknown) => {
  const s = v == null ? "" : typeof v === "string" ? v : JSON.stringify(v);
  // Neutralise spreadsheet formulas, then quote.
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return `"${safe.replace(/"/g, '""')}"`;
};

export function auditCsv(rows: { at: Date; actorType: string; actorName: string | null; actorId: string | null; action: string; targetType: string | null; targetId: string | null; summary: string; ip: string | null; userAgent: string | null; meta: unknown }[]): string {
  const head = ["Time (UTC)", "Actor type", "Actor", "Actor id", "Action", "Target type", "Target id", "Summary", "IP", "User agent", "Details"];
  const lines = rows.map((r) => [r.at.toISOString(), r.actorType, r.actorName, r.actorId, r.action, r.targetType, r.targetId, r.summary, r.ip, r.userAgent, r.meta].map(csvCell).join(","));
  return [head.map(csvCell).join(","), ...lines].join("\r\n") + "\r\n";
}
