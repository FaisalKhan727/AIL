import { NextResponse } from "next/server";
import { formatInTimeZone } from "date-fns-tz";
import { prisma } from "@/lib/prisma";
import { jsonError, requireAdmin } from "@/lib/api";
import { requireFeature } from "@/lib/server/subscription";
import { RESULTS } from "@/lib/inspections";
import { addDays } from "@/lib/profitability";
import { periodBounds } from "@/lib/server/payroll";
import { lookups } from "@/lib/server/ops";
import { actionOverdue, companyTz, ensureStarterTemplates, inspectionListSelect, submissionSchema, submitInspection } from "@/lib/server/inspections";

const YMD = /^\d{4}-\d{2}-\d{2}$/;

// Inspections, newest first, filtered by location, result and local dates
// (default: the last 30 days), with what the filters and forms need.
export async function GET(req: Request) {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  await ensureStarterTemplates(auth.companyId);
  const url = new URL(req.url);
  const tz = await companyTz(auth.companyId);
  const today = formatInTimeZone(new Date(), tz, "yyyy-MM-dd");
  const to = YMD.test(url.searchParams.get("to") ?? "") ? url.searchParams.get("to")! : today;
  const from = YMD.test(url.searchParams.get("from") ?? "") ? url.searchParams.get("from")! : addDays(to, -29);
  if (from > to) return jsonError("The start date is after the end date.", 400);
  const siteId = url.searchParams.get("siteId") || undefined;
  const result = url.searchParams.get("result") || undefined;
  if (result && !(RESULTS as readonly string[]).includes(result)) return jsonError("Unknown result filter.", 400);
  const b = periodBounds(from, to, tz);

  const [rows, look, templates, onDuty] = await Promise.all([
    prisma.inspection.findMany({
      where: { companyId: auth.companyId, completedAt: { gte: b.from, lt: b.to }, ...(siteId ? { siteId } : {}), ...(result ? { result } : {}) },
      select: inspectionListSelect,
      orderBy: { completedAt: "desc" },
      take: 1000,
    }),
    lookups(auth.companyId),
    prisma.inspectionTemplate.findMany({ where: { companyId: auth.companyId }, orderBy: [{ active: "desc" }, { name: "asc" }] }),
    prisma.shift.findMany({
      where: { site: { companyId: auth.companyId }, clockInAt: { not: null, gte: new Date(Date.now() - 24 * 3_600_000) }, clockOutAt: null, guardId: { not: null } },
      select: { id: true, siteId: true, guardId: true },
    }),
  ]);
  return NextResponse.json({
    from, to, today,
    inspections: rows.map((r) => ({
      id: r.id, siteId: r.siteId, siteName: look.siteName(r.siteId), templateName: r.templateName, inspectorName: r.inspectorName,
      viaApp: Boolean(r.supervisorGuardId), offline: Boolean(r.clientOpId), guardName: look.guardName(r.guardId),
      startedAt: r.startedAt, completedAt: r.completedAt, score: r.score, result: r.result, criticalFailed: r.criticalFailed,
      notified: Boolean(r.notifiedAt), photos: r._count.photos,
      openActions: r.actions.filter((a) => a.status === "OPEN").length,
      overdueActions: r.actions.filter((a) => actionOverdue(a, today)).length,
    })),
    sites: look.sites.filter((s) => s.active).map((s) => ({ id: s.id, name: s.name })),
    guards: look.guards.filter((g) => g.active).map((g) => ({ id: g.id, name: g.name })),
    onDuty: onDuty.map((s) => ({ shiftId: s.id, siteId: s.siteId, guardId: s.guardId!, name: look.guardName(s.guardId) ?? "" })),
    templates: templates.map((t) => ({ id: t.id, name: t.name, active: t.active, builtin: Boolean(t.builtinKey), items: t.items, updatedAt: t.updatedAt })),
  });
}

// An inspection carried out from the console (an admin on site with a laptop or tablet).
export async function POST(req: Request) {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  const gated = await requireFeature(auth.companyId, "inspections");
  if (gated) return gated;
  const parsed = submissionSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return jsonError(parsed.error.issues[0]?.message || "This inspection couldn't be read.", 400);
  const r = await submitInspection(auth.companyId, { kind: "admin", userId: auth.userId, name: auth.session.user.name || "Office" }, parsed.data);
  if (!r.ok) return jsonError(r.message, r.status);
  return NextResponse.json(r, { status: r.duplicate ? 200 : 201 });
}
