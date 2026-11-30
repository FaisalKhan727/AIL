import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { jsonError, requireAdmin } from "@/lib/api";
import { locationLimit } from "@/lib/server/subscription";
import { siteUpdateSchema } from "@/lib/validators";

async function ensureSiteInCompany(id: string, companyId: string) {
  return prisma.site.findFirst({ where: { id, companyId } });
}

export async function GET(_req: Request, { params }: { params: { id: string } }) {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  const site = await prisma.site.findFirst({
    where: { id: params.id, companyId: auth.companyId },
    include: {
      shifts: {
        orderBy: { startAt: "desc" },
        take: 50,
        include: { guard: true },
      },
    },
  });
  if (!site) return jsonError("not found", 404);
  // The QR secret never leaves the server.
  const { qrSecret, ...rest } = site;
  return NextResponse.json({ ...rest, qrEnabled: Boolean(qrSecret) });
}

export async function PATCH(req: Request, { params }: { params: { id: string } }) {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  const current = await ensureSiteInCompany(params.id, auth.companyId);
  if (!current) return jsonError("not found", 404);
  const body = await req.json().catch(() => null);
  const parsed = siteUpdateSchema.safeParse(body);
  if (!parsed.success) return jsonError("validation", 400, parsed.error.flatten());
  if ((parsed.data as { active?: boolean }).active === true && !current.active) {
    const over = await locationLimit(auth.companyId);
    if (over) return over;
  }
  const cid = (parsed.data as { clientId?: string | null }).clientId;
  if (cid && !(await prisma.client.findFirst({ where: { id: cid, companyId: auth.companyId }, select: { id: true } }))) return jsonError("That client isn't in your company.", 400);
  const { qrSecret, ...site } = await prisma.site.update({ where: { id: params.id }, data: parsed.data });
  return NextResponse.json({ ...site, qrEnabled: Boolean(qrSecret) });
}

export async function DELETE(_req: Request, { params }: { params: { id: string } }) {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  if (!(await ensureSiteInCompany(params.id, auth.companyId))) return jsonError("not found", 404);
  const shiftCount = await prisma.shift.count({ where: { siteId: params.id } });
  if (shiftCount === 0) {
    await prisma.site.delete({ where: { id: params.id } });
    return NextResponse.json({ ok: true, hardDeleted: true });
  }
  await prisma.site.update({ where: { id: params.id }, data: { active: false } });
  return NextResponse.json({ ok: true, hardDeleted: false, shiftCount });
}
