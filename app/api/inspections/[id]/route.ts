import { NextResponse } from "next/server";
import { formatInTimeZone } from "date-fns-tz";
import { prisma } from "@/lib/prisma";
import { jsonError, requireAdmin } from "@/lib/api";
import { answerLabel, itemFailed, parseItems, type Answers } from "@/lib/inspections";
import { lookups } from "@/lib/server/ops";
import { actionOverdue, companyTz } from "@/lib/server/inspections";

// One inspection with its answers, photos (ids only) and follow-up actions.
export async function GET(_req: Request, { params }: { params: { id: string } }) {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  const r = await prisma.inspection.findFirst({
    where: { id: params.id, companyId: auth.companyId },
    include: {
      photos: { select: { id: true, itemId: true, mime: true, size: true, createdAt: true }, orderBy: { createdAt: "asc" } },
      actions: { orderBy: { createdAt: "asc" } },
    },
  });
  if (!r) return jsonError("not found", 404);
  const [look, tz] = await Promise.all([lookups(auth.companyId), companyTz(auth.companyId)]);
  const today = formatInTimeZone(new Date(), tz, "yyyy-MM-dd");
  const items = parseItems(r.items);
  const answers = (r.answers ?? {}) as unknown as Answers;
  return NextResponse.json({
    id: r.id, siteId: r.siteId, siteName: look.siteName(r.siteId), templateName: r.templateName, inspectorName: r.inspectorName,
    viaApp: Boolean(r.supervisorGuardId), offline: Boolean(r.clientOpId), guardName: look.guardName(r.guardId),
    startedAt: r.startedAt, completedAt: r.completedAt, score: r.score, result: r.result, criticalFailed: r.criticalFailed,
    notes: r.notes, lat: r.lat, lng: r.lng, notifiedAt: r.notifiedAt,
    items: items.map((it) => ({ ...it, answer: answers[it.id] ?? null, label: answerLabel(it, answers[it.id]), failed: itemFailed(it, answers[it.id]) })),
    photos: r.photos.map((p) => ({ id: p.id, itemId: p.itemId, size: p.size, url: `/api/inspections/${r.id}/photos/${p.id}` })),
    actions: r.actions.map((a) => ({
      id: a.id, text: a.text, assignee: a.assignee, dueDate: a.dueDate ? a.dueDate.toISOString().slice(0, 10) : null, itemId: a.itemId,
      status: a.status, doneAt: a.doneAt, doneBy: a.doneBy, overdue: actionOverdue(a, today),
    })),
  });
}
