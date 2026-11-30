import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { jsonError, requireAdmin } from "@/lib/api";
import { CursorError, decodeCursor, pageArgs, pageHeaders, pageOf } from "@/lib/pagination";

export async function GET(req: Request) {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  const { searchParams } = new URL(req.url);
  const guardId = searchParams.get("guardId") || undefined;
  const direction = searchParams.get("direction") || undefined;
  const limit = Math.max(1, Math.min(parseInt(searchParams.get("limit") || "100", 10) || 100, 500));
  // ?cursor= (from the X-Next-Cursor header) continues with older messages.
  let after: string | null = null;
  try { after = searchParams.get("cursor") ? decodeCursor(searchParams.get("cursor")!) : null; } catch (e) { if (e instanceof CursorError) return jsonError("Invalid cursor", 400); throw e; }
  const page = { limit, after, paged: true };

  const logs = await prisma.smsLog.findMany({
    where: {
      guard: { companyId: auth.companyId },
      ...(guardId ? { guardId } : {}),
      ...(direction ? { direction } : {}),
    },
    include: { guard: true },
    orderBy: [{ receivedAt: "desc" }, { id: "desc" }],
    ...pageArgs(page),
  });
  const { items, nextCursor } = pageOf(logs, page);
  return NextResponse.json(items, { headers: pageHeaders(nextCursor) });
}
