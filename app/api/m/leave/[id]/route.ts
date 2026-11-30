import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { jsonError, requireGuard } from "@/lib/api";

const schema = z.object({ action: z.literal("cancel") });

// Cancel one of my leave requests while it's still waiting for a decision.
export async function POST(req: Request, { params }: { params: { id: string } }) {
  const auth = await requireGuard();
  if ("error" in auth) return auth.error;
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return jsonError("Something went wrong with that request. Refresh and try again.", 400);
  const r = await prisma.leaveRequest.updateMany({
    where: { id: params.id, companyId: auth.companyId, guardId: auth.guardId, status: "PENDING" },
    data: { status: "CANCELLED", decidedAt: new Date() },
  });
  if (!r.count) return jsonError("Only a request that's still pending can be cancelled. Talk to the office about approved leave.", 409);
  return NextResponse.json({ ok: true });
}
