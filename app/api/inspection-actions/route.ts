import { NextResponse } from "next/server";
import { formatInTimeZone } from "date-fns-tz";
import { prisma } from "@/lib/prisma";
import { requireAdmin } from "@/lib/api";
import { lookups } from "@/lib/server/ops";
import { actionOverdue, companyTz } from "@/lib/server/inspections";

// Follow-up actions from inspections: open ones first (overdue, then by due
// date), then the most recently done.
export async function GET(req: Request) {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  const status = new URL(req.url).searchParams.get("status");
  const [rows, look, tz] = await Promise.all([
    prisma.inspectionAction.findMany({
      where: { companyId: auth.companyId, ...(status === "OPEN" || status === "DONE" ? { status } : {}) },
      include: { inspection: { select: { id: true, siteId: true, templateName: true, completedAt: true, result: true } } },
      orderBy: [{ status: "desc" }, { dueDate: { sort: "asc", nulls: "last" } }, { createdAt: "desc" }],
      take: 500,
    }),
    lookups(auth.companyId),
    companyTz(auth.companyId),
  ]);
  const today = formatInTimeZone(new Date(), tz, "yyyy-MM-dd");
  return NextResponse.json({
    today,
    actions: rows.map((a) => ({
      id: a.id, text: a.text, assignee: a.assignee, dueDate: a.dueDate ? a.dueDate.toISOString().slice(0, 10) : null,
      status: a.status, doneAt: a.doneAt, doneBy: a.doneBy, overdue: actionOverdue(a, today), createdAt: a.createdAt,
      inspectionId: a.inspection.id, siteName: look.siteName(a.inspection.siteId), templateName: a.inspection.templateName,
      inspectedAt: a.inspection.completedAt, result: a.inspection.result,
    })),
  });
}
