import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { jsonError, requireAdmin } from "@/lib/api";
import { enrolMandatory, LOCKED_KEYS } from "@/lib/server/training";
import { options } from "../options";

const load = (id: string, companyId: string) => prisma.course.findFirst({ where: { id, companyId }, include: options.include });

export async function GET(_req: Request, { params }: { params: { id: string } }) {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  const row = await load(params.id, auth.companyId);
  return row ? NextResponse.json(row) : jsonError("not found", 404);
}

export async function PATCH(req: Request, { params }: { params: { id: string } }) {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  const cur = await load(params.id, auth.companyId);
  if (!cur) return jsonError("not found", 404);
  const parsed = options.schema.partial().safeParse(await req.json().catch(() => null));
  if (!parsed.success) return jsonError(parsed.error.issues[0]?.message || "validation", 400);
  let data = parsed.data;
  if (cur.libraryKey) {
    // Library material comes from the platform. A company chooses when it's
    // due and, for optional library courses, whether it's required or used.
    const locked = LOCKED_KEYS.has(cur.libraryKey);
    data = { dueDays: data.dueDays, ...(locked ? {} : { mandatory: data.mandatory, active: data.active }) };
  }
  const row = await prisma.course.update({ where: { id: cur.id }, data, include: options.include });
  const assigned = row.mandatory && row.active ? await enrolMandatory(auth.companyId, { courseId: row.id }) : 0;
  return NextResponse.json({ ...row, assigned });
}

export async function DELETE(_req: Request, { params }: { params: { id: string } }) {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  const cur = await load(params.id, auth.companyId);
  if (!cur) return jsonError("not found", 404);
  if (cur.libraryKey) return jsonError(LOCKED_KEYS.has(cur.libraryKey) ? "Mandatory training from the Vigilo library can't be removed." : "Library courses can't be deleted. Untick Active to hide it from staff.", 409);
  await prisma.course.delete({ where: { id: cur.id } });
  return NextResponse.json({ ok: true });
}
