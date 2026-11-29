import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { jsonError, requireAdmin } from "@/lib/api";
import { enrolMandatory, syncTraining, syncTrainingSoon } from "@/lib/server/training";
import { options } from "./options";

// Courses: the built-in library (installed for the company on first view)
// plus the company's own. Viewing also assigns mandatory courses to anyone
// who's missing them.
export async function GET() {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  // Always install the library if this company has none of it yet; otherwise
  // re-sync at most every few minutes.
  const hasLibrary = await prisma.course.count({ where: { companyId: auth.companyId, libraryKey: { not: null } } });
  if (!hasLibrary) await syncTraining(auth.companyId);
  else await syncTrainingSoon(`co:${auth.companyId}`, () => syncTraining(auth.companyId));
  const rows = await prisma.course.findMany({ where: { companyId: auth.companyId }, include: options.include, orderBy: [{ mandatory: "desc" }, { active: "desc" }, { title: "asc" }] });
  return NextResponse.json(rows);
}

export async function POST(req: Request) {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  const parsed = options.schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return jsonError(parsed.error.issues[0]?.message || "validation", 400);
  const row = await prisma.course.create({ data: { ...parsed.data, companyId: auth.companyId } });
  const assigned = row.mandatory ? await enrolMandatory(auth.companyId, { courseId: row.id }) : 0;
  return NextResponse.json({ ...row, assigned }, { status: 201 });
}
