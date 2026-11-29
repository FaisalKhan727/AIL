import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { jsonError, requireAdmin } from "@/lib/api";
import { rosterUpdateSchema } from "@/lib/validators";

async function ensureRoster(id: string, companyId: string) {
  return prisma.roster.findFirst({ where: { id, companyId } });
}

export async function GET(_req: Request, { params }: { params: { id: string } }) {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  const roster = await prisma.roster.findFirst({
    where: { id: params.id, companyId: auth.companyId },
    include: {
      shifts: {
        orderBy: { startAt: "asc" },
        include: { guard: true, site: true },
      },
    },
  });
  if (!roster) return jsonError("not found", 404);
  return NextResponse.json(roster);
}

export async function PATCH(req: Request, { params }: { params: { id: string } }) {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  if (!(await ensureRoster(params.id, auth.companyId))) return jsonError("not found", 404);
  const body = await req.json().catch(() => null);
  const parsed = rosterUpdateSchema.safeParse(body);
  if (!parsed.success) return jsonError("validation", 400, parsed.error.flatten());
  const data = parsed.data;
  const roster = await prisma.roster.update({
    where: { id: params.id },
    data: {
      name: data.name,
      startDate: data.startDate ? new Date(data.startDate) : undefined,
      endDate: data.endDate ? new Date(data.endDate) : undefined,
      status: data.status,
    },
  });
  return NextResponse.json(roster);
}

export async function DELETE(_req: Request, { params }: { params: { id: string } }) {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  if (!(await ensureRoster(params.id, auth.companyId))) return jsonError("not found", 404);
  // Deleting a roster deletes its shifts; refuse if any of them is a record of work.
  const worked = await prisma.shift.count({ where: { rosterId: params.id, OR: [{ payRunId: { not: null } }, { invoiceId: { not: null } }, { clockInAt: { not: null } }, { tsStatus: "APPROVED" }] } });
  if (worked) return jsonError(`${worked} shift${worked === 1 ? " in this roster has" : "s in this roster have"} been worked, paid or invoiced, so the roster is kept. Delete the remaining unworked shifts individually instead.`, 409);
  await prisma.roster.delete({ where: { id: params.id } });
  return NextResponse.json({ ok: true });
}
