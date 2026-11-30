import { NextResponse } from "next/server";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { requireAdmin } from "@/lib/api";
import { normalisePhone } from "@/lib/phone";
import { guardCompliance } from "@/lib/licences";
import { DOC_EXPIRING_DAYS, checklistProgress, toCsv } from "@/lib/hr";
import { auditAdmin } from "@/lib/server/audit";
import { hasHrAccess, ymd } from "@/lib/server/hr";

export const dynamic = "force-dynamic";

const LEVEL_LABEL = { ok: "Cleared", warn: "Attention", block: "Not cleared" } as const;
const TYPE_LABEL: Record<string, string> = { FULL_TIME: "Full-time", PART_TIME: "Part-time", CASUAL: "Casual" };

/**
 * The Employees list with compliance and HR columns, filters and CSV export
 * (?format=csv). Compliance and licence columns for every admin; documents
 * and onboarding columns (and their filters) only with HR access.
 *
 *   q, active (true|false|all), type (CASUAL|PART_TIME|FULL_TIME),
 *   compliance (ok|warn|block), documents (expiring), onboarding (incomplete),
 *   sort (name|expiry), offset, limit
 */
export async function GET(req: Request) {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  const sp = new URL(req.url).searchParams;
  const hr = await hasHrAccess(auth);
  const q = sp.get("q")?.trim();
  const ci = (v: string) => ({ contains: v, mode: "insensitive" as const });
  const words = q ? q.split(/\s+/) : [];
  const active = sp.get("active") ?? "true";
  const type = sp.get("type");
  const now = new Date();
  const horizon = new Date(now.getTime() + (DOC_EXPIRING_DAYS + 1) * 86_400_000);

  const where: Prisma.GuardWhereInput = {
    companyId: auth.companyId,
    ...(active === "true" ? { active: true } : active === "false" ? { active: false } : {}),
    ...(type && ["CASUAL", "PART_TIME", "FULL_TIME"].includes(type) ? { employmentType: type } : {}),
    ...(q ? {
      OR: [
        { firstName: ci(q) }, { lastName: ci(q) }, { email: ci(q) }, { licenceNumber: ci(q) }, { payrollRef: ci(q) },
        { phone: { contains: normalisePhone(q) ?? q.replace(/\s+/g, "") } },
        ...(words.length === 2 ? [{ AND: [{ firstName: ci(words[0]) }, { lastName: ci(words[1]) }] }] : []),
      ],
    } : {}),
  };
  const guards = await prisma.guard.findMany({
    where,
    orderBy: [{ active: "desc" }, { lastName: "asc" }, { firstName: "asc" }, { id: "asc" }],
    take: 20_000,
    select: {
      id: true, firstName: true, lastName: true, phone: true, email: true, active: true, employmentType: true, payRate: true, payrollRef: true,
      licenceNumber: true, licenceExpiry: true,
      licences: { select: { type: true, number: true, expiryDate: true, verification: true } },
      ...(hr ? {
        employeeDocuments: { where: { expiryDate: { not: null, lte: horizon } }, select: { expiryDate: true } },
        hrChecklist: { where: { kind: "ONBOARDING" }, select: { completedAt: true, dueAt: true } },
        hrProfile: { select: { visaExpiry: true, positionTitle: true } },
      } : {}),
    },
  });

  type Row = (typeof guards)[number] & { employeeDocuments?: { expiryDate: Date | null }[]; hrChecklist?: { completedAt: Date | null; dueAt: Date | null }[]; hrProfile?: { visaExpiry: Date | null; positionTitle: string | null } | null };
  let rows = (guards as Row[]).map((g) => {
    const c = guardCompliance(g.licences, now);
    const expiries = g.licences.map((l) => l.expiryDate).filter((d): d is Date => Boolean(d));
    const soonest = expiries.length ? new Date(Math.min(...expiries.map((d) => d.getTime()))) : g.licences.length ? null : g.licenceExpiry;
    const visa = g.hrProfile?.visaExpiry && g.hrProfile.visaExpiry <= horizon ? 1 : 0;
    const onb = g.hrChecklist?.length ? checklistProgress(g.hrChecklist, now) : null;
    return {
      id: g.id, firstName: g.firstName, lastName: g.lastName, phone: g.phone, email: g.email, active: g.active,
      employmentType: g.employmentType, payRate: g.payRate, payrollRef: g.payrollRef,
      licenceNumber: g.licences.find((l) => l.type.startsWith("SECURITY"))?.number ?? g.licenceNumber,
      compliance: { level: c.level, issues: c.issues.map((i) => i.message) },
      licenceExpiry: ymd(soonest),
      ...(hr ? {
        positionTitle: g.hrProfile?.positionTitle ?? null,
        documentsExpiring: (g.employeeDocuments?.length ?? 0) + visa,
        onboarding: onb ? { done: onb.done, total: onb.total, overdue: onb.overdue, complete: onb.complete } : null,
      } : {}),
    };
  });

  const comp = sp.get("compliance");
  if (comp && ["ok", "warn", "block"].includes(comp)) rows = rows.filter((r) => r.compliance.level === comp);
  if (hr && sp.get("documents") === "expiring") rows = rows.filter((r) => (r.documentsExpiring ?? 0) > 0);
  if (hr && sp.get("onboarding") === "incomplete") rows = rows.filter((r) => r.onboarding && !r.onboarding.complete);
  if (sp.get("sort") === "expiry") rows.sort((a, b) => (a.licenceExpiry ?? "9999").localeCompare(b.licenceExpiry ?? "9999"));

  if (sp.get("format") === "csv") {
    const head = ["First name", "Last name", "Mobile", "Email", "Status", "Employment type", "Payroll ref", "Security licence", "Licence expiry (soonest)", "Compliance", "Compliance issues", ...(hr ? ["Position", "Documents expiring", "Onboarding"] : [])];
    const body = rows.map((r) => [
      r.firstName, r.lastName, r.phone, r.email, r.active ? "Active" : "Inactive", TYPE_LABEL[r.employmentType] ?? r.employmentType, r.payrollRef,
      r.licenceNumber, r.licenceExpiry, LEVEL_LABEL[r.compliance.level], r.compliance.issues.join("; "),
      ...(hr ? [r.positionTitle, r.documentsExpiring, r.onboarding ? `${r.onboarding.done}/${r.onboarding.total}` : ""] : []),
    ]);
    await auditAdmin(auth, "export.downloaded", { targetType: "GUARD", summary: `Exported ${rows.length} employee${rows.length === 1 ? "" : "s"}`, meta: { export: "employees", rows: rows.length, hrColumns: hr } });
    return new Response(toCsv(head, body), {
      headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="employees-${now.toISOString().slice(0, 10)}.csv"`, "cache-control": "private, no-store" },
    });
  }

  const offset = Math.max(0, Number(sp.get("offset")) || 0);
  const limit = Math.min(500, Math.max(1, Number(sp.get("limit")) || 100));
  const counts = { total: rows.length, block: rows.filter((r) => r.compliance.level === "block").length, warn: rows.filter((r) => r.compliance.level === "warn").length };
  return NextResponse.json({ hrAccess: hr, counts, rows: rows.slice(offset, offset + limit), nextOffset: offset + limit < rows.length ? offset + limit : null });
}
