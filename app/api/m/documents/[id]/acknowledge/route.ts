import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { jsonError, requireGuard } from "@/lib/api";
import { audit } from "@/lib/server/audit";
import { acknowledgementError } from "@/lib/hr";
import { syncDetectedItems } from "@/lib/server/hr";

export const dynamic = "force-dynamic";

const schema = z.object({ name: z.string().trim().min(1, "Type your full name").max(120) });

/** The employee confirms they've read a document by typing their name. Once only. */
export async function POST(req: Request, { params }: { params: { id: string } }) {
  const auth = await requireGuard();
  if ("error" in auth) return auth.error;
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return jsonError(parsed.error.issues[0]?.message || "Type your full name", 400);
  const [doc, guard] = await Promise.all([
    prisma.employeeDocument.findFirst({ where: { id: params.id, guardId: auth.guardId, companyId: auth.companyId, visibleToEmployee: true } }),
    prisma.guard.findUniqueOrThrow({ where: { id: auth.guardId }, select: { firstName: true, lastName: true } }),
  ]);
  if (!doc) return jsonError("not found", 404);
  const err = acknowledgementError(doc, parsed.data.name, guard);
  if (err) return jsonError(err, doc.acknowledgedAt ? 409 : 400);
  const at = new Date();
  // Conditional update: two taps at once still record one acknowledgement.
  const r = await prisma.employeeDocument.updateMany({ where: { id: doc.id, acknowledgedAt: null }, data: { acknowledgedAt: at, acknowledgedName: parsed.data.name.replace(/\s+/g, " ") } });
  if (r.count === 0) return jsonError("You've already acknowledged this document.", 409);
  await audit({
    companyId: auth.companyId, actorType: "GUARD", actorId: auth.guardId, actorName: `${guard.firstName} ${guard.lastName}`,
    action: "hr.document_acknowledged", targetType: "GUARD", targetId: auth.guardId,
    summary: `${guard.firstName} ${guard.lastName} acknowledged "${doc.title}"`, meta: { documentId: doc.id, typedName: parsed.data.name },
  });
  await syncDetectedItems(auth.guardId);
  return NextResponse.json({ ok: true, acknowledgedAt: at });
}
