import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { jsonError } from "@/lib/api";
import { fieldAdmin } from "@/lib/server/field-ops/common";
import { displayAnswers } from "@/lib/server/field-ops/forms";
import { parseFields, type Answers } from "@/lib/field-ops/forms";

/** One submission with its answers (photos and signatures as file links). */
export async function GET(_req: Request, { params }: { params: { id: string } }) {
  const auth = await fieldAdmin("customForms");
  if ("error" in auth) return auth.error;
  const s = await prisma.formSubmission.findFirst({ where: { id: params.id, companyId: auth.companyId }, include: { files: { select: { id: true, fieldId: true, kind: true } } } });
  if (!s) return jsonError("Submission not found", 404);
  const site = s.siteId ? await prisma.site.findFirst({ where: { id: s.siteId, companyId: auth.companyId }, select: { name: true } }) : null;
  return NextResponse.json({
    id: s.id, form: s.templateName, version: s.version, siteName: site?.name ?? null, submittedBy: s.submittedBy, submittedAt: s.submittedAt.toISOString(), receivedAt: s.receivedAt.toISOString(),
    recordedOffline: s.recordedOffline, lat: s.lat, lng: s.lng,
    answers: displayAnswers(parseFields(s.fields), s.answers as Answers, s.files),
  });
}
