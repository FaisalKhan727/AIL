// The field operations section of a client service report: occurrence book
// entries (unless the company turns that off) and submissions of forms marked
// "attach to service report", at the client's locations in the period.
import { formatInTimeZone } from "date-fns-tz";
import { prisma } from "@/lib/prisma";
import { moduleOn } from "@/lib/server/modules";
import { settingsOf } from "@/lib/server/field-ops/common";
import { portalAuthor } from "@/lib/server/field-ops/portal";
import { OCCURRENCE_LABEL, REPORT_DAR_KEY, type OccurrenceCategory } from "@/lib/field-ops/registers";
import { answerText, parseFields, type Answers } from "@/lib/field-ops/forms";
import { SHOW_NAMES_KEY } from "@/lib/client-portal";

const MAX_ROWS = 300;

export async function fieldOpsReport(companyId: string, siteIds: string[], bounds: { from: Date; to: Date }, tz: string, siteName: (id: string) => string) {
  if (!siteIds.length) return null;
  const [security, cfg] = await Promise.all([moduleOn(companyId, "security"), settingsOf(companyId, [REPORT_DAR_KEY, SHOW_NAMES_KEY])]);
  const showNames = cfg[SHOW_NAMES_KEY] === "true";
  const includeDar = security && cfg[REPORT_DAR_KEY] !== "false";
  const [entries, templates] = await Promise.all([
    includeDar ? prisma.occurrenceEntry.findMany({
      where: { companyId, siteId: { in: siteIds }, clientVisible: true, occurredAt: { gte: bounds.from, lt: bounds.to } },
      select: { id: true, siteId: true, category: true, text: true, occurredAt: true, guardId: true, adminUserId: true, authorName: true },
      orderBy: { occurredAt: "asc" },
    }) : Promise.resolve([]),
    prisma.formTemplate.findMany({ where: { companyId, attachToReport: true }, select: { id: true } }),
  ]);
  const subs = templates.length ? await prisma.formSubmission.findMany({
    where: { companyId, templateId: { in: templates.map((t) => t.id) }, siteId: { in: siteIds }, submittedAt: { gte: bounds.from, lt: bounds.to } },
    select: { id: true, templateName: true, siteId: true, submittedAt: true, submittedBy: true, guardId: true, fields: true, answers: true },
    orderBy: { submittedAt: "asc" },
    take: MAX_ROWS,
  }) : [];
  if (!includeDar && !subs.length) return null;
  const byCategory: Record<string, number> = {};
  for (const e of entries) byCategory[e.category] = (byCategory[e.category] ?? 0) + 1;
  return {
    activity: includeDar ? {
      total: entries.length,
      byCategory: Object.entries(byCategory).map(([k, n]) => ({ label: OCCURRENCE_LABEL[k as OccurrenceCategory] ?? k, count: n })).sort((a, b) => b.count - a.count),
      truncated: entries.length > MAX_ROWS,
      rows: entries.slice(-MAX_ROWS).map((e) => ({
        id: e.id, date: formatInTimeZone(e.occurredAt, tz, "yyyy-MM-dd"), time: formatInTimeZone(e.occurredAt, tz, "HH:mm"), siteName: siteName(e.siteId),
        category: OCCURRENCE_LABEL[e.category as OccurrenceCategory] ?? e.category, text: e.text.length > 400 ? `${e.text.slice(0, 397)}…` : e.text, author: portalAuthor(e, showNames),
      })),
    } : null,
    forms: subs.map((s) => {
      const fields = parseFields(s.fields);
      const ans = s.answers as Answers;
      return {
        id: s.id, form: s.templateName, date: formatInTimeZone(s.submittedAt, tz, "yyyy-MM-dd"), time: formatInTimeZone(s.submittedAt, tz, "HH:mm"),
        siteName: s.siteId ? siteName(s.siteId) : "", by: showNames || !s.guardId ? s.submittedBy : "Guard",
        summary: fields.filter((f) => !["heading", "photo", "signature", "location"].includes(f.type)).slice(0, 4).map((f) => `${f.label}: ${answerText(f, ans[f.id]) || "—"}`).join("; "),
      };
    }),
  };
}
