import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { jsonError, requireAdmin } from "@/lib/api";
import { queueRosterSms } from "@/lib/sms/dispatch";
import { log } from "@/lib/log";

export async function POST(_req: Request, { params }: { params: { id: string } }) {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  const owned = await prisma.roster.findFirst({ where: { id: params.id, companyId: auth.companyId } });
  if (!owned) return jsonError("not found", 404);
  try {
    // Queued, one text per employee who hasn't replied (see the publish route).
    const queued = await queueRosterSms(params.id, auth.companyId);
    return NextResponse.json({ ok: true, sent: queued, queued, failedCount: 0, failed: [] });
  } catch (e: unknown) {
    log.error("resend", { err: e });
    return jsonError("The texts couldn't be sent. Check the SMS settings and try again.", 500);
  }
}
