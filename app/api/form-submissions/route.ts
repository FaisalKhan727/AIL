import { NextResponse } from "next/server";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { fieldAdmin } from "@/lib/server/field-ops/common";
import { companyTz } from "@/lib/server/inspections";
import { localMidnight } from "@/lib/server/client-portal";
import { answerText, csvCell, parseFields, type Answers } from "@/lib/field-ops/forms";
import { fmtInTz } from "@/lib/date";

const YMD = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Submissions, newest first: filter by form, location, local dates and text.
 * ?format=csv exports one form's submissions (one column per field).
 */
export async function GET(req: Request) {
  const auth = await fieldAdmin("customForms");
  if ("error" in auth) return auth.error;
  const q = new URL(req.url).searchParams;
  const tz = await companyTz(auth.companyId);
  const where: Prisma.FormSubmissionWhereInput = { companyId: auth.companyId };
  const templateId = q.get("formId");
  if (templateId) where.templateId = templateId;
  const siteId = q.get("siteId");
  if (siteId) where.siteId = siteId;
  const from = q.get("from"), to = q.get("to");
  if ((from && YMD.test(from)) || (to && YMD.test(to))) {
    where.submittedAt = {
      ...(from && YMD.test(from) ? { gte: localMidnight(from, tz) } : {}),
      ...(to && YMD.test(to) ? { lt: new Date(localMidnight(to, tz).getTime() + 86_400_000) } : {}),
    };
  }
  const text = q.get("q")?.trim().toLowerCase();
  if (text) where.searchText = { contains: text };
  const csv = q.get("format") === "csv";
  const rows = await prisma.formSubmission.findMany({
    where,
    select: { id: true, templateId: true, templateName: true, version: true, fields: true, answers: true, siteId: true, submittedBy: true, submittedAt: true, recordedOffline: true, guardId: true, files: { select: { id: true, fieldId: true, kind: true } } },
    orderBy: { submittedAt: "desc" },
    take: csv ? 5000 : 500,
  });
  const sites = new Map((await prisma.site.findMany({ where: { companyId: auth.companyId, id: { in: [...new Set(rows.map((r) => r.siteId).filter((x): x is string => Boolean(x)))] } }, select: { id: true, name: true } })).map((s) => [s.id, s.name]));

  if (csv) {
    // Columns: the latest version's fields, plus any older fields seen in the rows.
    const cols: { id: string; label: string; type: string }[] = [];
    for (const r of rows) for (const f of parseFields(r.fields)) if (f.type !== "heading" && !cols.some((c) => c.id === f.id)) cols.push({ id: f.id, label: f.label, type: f.type });
    const head = ["Submitted", "Form", "Version", "Location", "Submitted by", "Saved offline", ...cols.map((c) => c.label)];
    const lines = [head.map(csvCell).join(",")];
    for (const r of rows) {
      const ans = r.answers as Answers;
      const fileIds = new Set(r.files.map((f) => f.fieldId));
      lines.push([
        fmtInTz(r.submittedAt, "yyyy-MM-dd HH:mm", tz), r.templateName, String(r.version), r.siteId ? sites.get(r.siteId) ?? "" : "", r.submittedBy, r.recordedOffline ? "yes" : "",
        ...cols.map((c) => (c.type === "photo" || c.type === "signature" ? (fileIds.has(c.id) ? (c.type === "signature" ? "Signed" : "Photo attached") : "") : answerText({ type: c.type as never }, ans[c.id]))),
      ].map(csvCell).join(","));
    }
    return new NextResponse(lines.join("\r\n"), { headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="form-submissions.csv"` } });
  }

  return NextResponse.json({
    submissions: rows.map((r) => {
      const fields = parseFields(r.fields);
      const ans = r.answers as Answers;
      const preview = fields.filter((f) => f.type !== "heading" && f.type !== "photo" && f.type !== "signature").slice(0, 3).map((f) => `${f.label}: ${answerText(f, ans[f.id]) || "—"}`).join(" · ");
      return { id: r.id, templateId: r.templateId, form: r.templateName, version: r.version, siteName: r.siteId ? sites.get(r.siteId) ?? "" : null, submittedBy: r.submittedBy, submittedAt: r.submittedAt.toISOString(), recordedOffline: r.recordedOffline, files: r.files.length, preview };
    }),
  });
}
