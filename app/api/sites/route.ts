import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { jsonError, requireAdmin } from "@/lib/api";
import { locationLimit } from "@/lib/server/subscription";
import { siteCreateSchema } from "@/lib/validators";

export async function GET(req: Request) {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  const { searchParams } = new URL(req.url);
  const q = searchParams.get("q")?.trim();
  const sites = await prisma.site.findMany({
    where: {
      companyId: auth.companyId,
      ...(q ? { OR: [{ name: { contains: q, mode: "insensitive" } }, { address: { contains: q, mode: "insensitive" } }] } : {}),
    },
    orderBy: [{ active: "desc" }, { name: "asc" }],
  });
  // The QR secret never leaves the server.
  return NextResponse.json(sites.map(({ qrSecret, ...s }) => ({ ...s, qrEnabled: Boolean(qrSecret) })));
}

export async function POST(req: Request) {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  const body = await req.json().catch(() => null);
  const parsed = siteCreateSchema.safeParse(body);
  if (!parsed.success) return jsonError("validation", 400, parsed.error.flatten());
  if ((parsed.data as { active?: boolean }).active !== false) {
    const over = await locationLimit(auth.companyId);
    if (over) return over;
  }
  const cid = (parsed.data as { clientId?: string | null }).clientId;
  if (cid && !(await prisma.client.findFirst({ where: { id: cid, companyId: auth.companyId }, select: { id: true } }))) return jsonError("That client isn't in your company.", 400);
  const site = await prisma.site.create({ data: { ...parsed.data, companyId: auth.companyId } });
  return NextResponse.json(site, { status: 201 });
}
