import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { jsonError } from "@/lib/api";
import { auditAdmin, fieldAdmin } from "@/lib/server/field-ops/common";

const schema = z.object({ reviewed: z.boolean().optional(), clientVisible: z.boolean().optional() });

/** Mark an entry reviewed (or not), or hide it from the client portal. The text itself is never edited. */
export async function PATCH(req: Request, { params }: { params: { id: string } }) {
  const auth = await fieldAdmin("security");
  if ("error" in auth) return auth.error;
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return jsonError("That change couldn't be read.", 400);
  const row = await prisma.occurrenceEntry.findFirst({ where: { id: params.id, companyId: auth.companyId }, select: { id: true } });
  if (!row) return jsonError("Entry not found", 404);
  const d = parsed.data;
  await prisma.occurrenceEntry.update({
    where: { id: row.id },
    data: {
      ...(d.reviewed === undefined ? {} : d.reviewed ? { reviewedAt: new Date(), reviewedBy: auth.name } : { reviewedAt: null, reviewedBy: null }),
      ...(d.clientVisible === undefined ? {} : { clientVisible: d.clientVisible }),
    },
  });
  await auditAdmin(auth, "occurrence.updated", `${auth.name} ${d.reviewed ? "reviewed" : "updated"} an occurrence book entry`, { type: "occurrence", id: row.id }, d);
  return NextResponse.json({ ok: true });
}
