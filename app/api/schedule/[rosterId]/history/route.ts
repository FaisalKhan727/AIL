import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { jsonError, requireAdmin } from "@/lib/api";
import { pageArgs, pageHeaders, pageOf, pageParams } from "@/lib/pagination";

// Change history for a roster (or one shift with ?shiftId=), newest first:
// the latest 200, or pages with ?limit=&cursor= (X-Next-Cursor).
export async function GET(req: Request, { params }: { params: { rosterId: string } }) {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  const roster = await prisma.roster.findFirst({ where: { id: params.rosterId, companyId: auth.companyId }, select: { id: true } });
  if (!roster) return jsonError("not found", 404);
  const url = new URL(req.url);
  const shiftId = url.searchParams.get("shiftId");
  let page;
  try { page = pageParams(url, { defaultLimit: 100, max: 500, unpaged: 200 }); } catch { return jsonError("Invalid cursor", 400); }
  const rows = await prisma.shiftChange.findMany({
    where: { companyId: auth.companyId, ...(shiftId ? { shiftId } : { OR: [{ rosterId: roster.id }, { shift: { rosterId: roster.id } }] }) },
    orderBy: [{ at: "desc" }, { id: "desc" }],
    ...pageArgs(page),
  });
  const { items, nextCursor } = pageOf(rows, page);
  return NextResponse.json(items, { headers: pageHeaders(nextCursor) });
}
