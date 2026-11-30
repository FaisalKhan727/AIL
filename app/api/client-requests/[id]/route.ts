import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { jsonError, requireAdmin } from "@/lib/api";
import { REQUEST_STATUSES } from "@/lib/client-portal";
import { actorName } from "@/lib/server/crud";

const schema = z.object({
  status: z.enum(REQUEST_STATUSES).optional(),
  response: z.string().trim().max(3000).nullable().optional(),
});

/** Acknowledge, complete or decline a client's request, with a reply the client sees. */
export async function PATCH(req: Request, { params }: { params: { id: string } }) {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return jsonError(parsed.error.issues[0]?.message || "validation", 400);
  const row = await prisma.clientRequest.findFirst({ where: { id: params.id, companyId: auth.companyId } });
  if (!row) return jsonError("not found", 404);
  const d = parsed.data;
  if (d.status === "DECLINED" && !(d.response ?? row.response)) return jsonError("Tell the client why you're declining.", 400);
  const updated = await prisma.clientRequest.update({
    where: { id: row.id },
    data: {
      status: d.status,
      response: d.response === undefined ? undefined : d.response || null,
      respondedBy: actorName(auth),
      respondedAt: new Date(),
    },
  });
  return NextResponse.json(updated);
}
