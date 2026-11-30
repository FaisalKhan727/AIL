import { NextResponse } from "next/server";
import { z } from "zod";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { jsonError, requireOwner } from "@/lib/api";
import { normaliseRules } from "@/lib/payroll";
import { actorName } from "@/lib/server/crud";
import { auditAdmin } from "@/lib/server/audit";

const schema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("save"), name: z.string().trim().min(2).max(80).optional(), effectiveFrom: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), source: z.string().trim().max(200).optional(), notes: z.string().trim().max(1000).optional(), rules: z.record(z.string(), z.unknown()).optional() }),
  z.object({ action: z.literal("approve") }),
  z.object({ action: z.literal("retire") }),
]);

/**
 * Drafts can be edited; approving locks them. When the company has more than
 * one owner, a version must be approved by an owner who didn't write it, so
 * rates used for payroll are always checked by a second person.
 */
export async function POST(req: Request, { params }: { params: { id: string } }) {
  const auth = await requireOwner();
  if ("error" in auth) return auth.error;
  const row = await prisma.payRuleSet.findFirst({ where: { id: params.id, companyId: auth.companyId } });
  if (!row) return jsonError("not found", 404);
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return jsonError(parsed.error.issues[0]?.message || "validation", 400);
  const d = parsed.data;
  const me = actorName(auth);
  if (d.action === "save") {
    if (row.status !== "DRAFT") return jsonError("Approved versions can't be changed. Start a new version instead.", 409);
    await prisma.payRuleSet.update({
      where: { id: row.id },
      data: {
        name: d.name, source: d.source, notes: d.notes,
        effectiveFrom: d.effectiveFrom ? new Date(`${d.effectiveFrom}T00:00:00Z`) : undefined,
        rules: d.rules ? (normaliseRules(d.rules) as unknown as Prisma.InputJsonValue) : undefined,
      },
    });
    return NextResponse.json({ ok: true });
  }
  if (d.action === "approve") {
    if (row.status !== "DRAFT") return jsonError("Only drafts can be approved.", 409);
    const owners = await prisma.adminUser.count({ where: { companyId: auth.companyId, role: "OWNER", disabledAt: null } });
    if (owners > 1 && row.createdBy === me) return jsonError("Another owner needs to check and approve this version.", 403);
    const paid = await prisma.payRun.count({ where: { companyId: auth.companyId, status: "FINALISED", periodEnd: { gte: row.effectiveFrom } } });
    if (paid) return jsonError("Pay runs on or after this date are already finalised. Set the effective date after the last finalised pay run.", 409);
    await prisma.payRuleSet.update({ where: { id: row.id }, data: { status: "APPROVED", approvedBy: me, approvedAt: new Date() } });
    await auditAdmin(auth, "payroll.rules_approved", { targetType: "PAY_RULE_SET", targetId: row.id, summary: `Approved pay rules "${row.name}" from ${row.effectiveFrom.toISOString().slice(0, 10)}`, meta: { createdBy: row.createdBy } });
    return NextResponse.json({ ok: true });
  }
  // retire: an approved version stops applying from its date (the previous one applies again); drafts are deleted
  if (row.status === "DRAFT") { await prisma.payRuleSet.delete({ where: { id: row.id } }); return NextResponse.json({ ok: true }); }
  const paid = await prisma.payRun.count({ where: { companyId: auth.companyId, status: "FINALISED", periodEnd: { gte: row.effectiveFrom } } });
  if (paid) return jsonError("This version has been used for finalised pay runs, so it's kept.", 409);
  const approvedLeft = await prisma.payRuleSet.count({ where: { companyId: auth.companyId, status: "APPROVED", id: { not: row.id } } });
  if (!approvedLeft) return jsonError("This is the only approved version.", 409);
  await prisma.payRuleSet.update({ where: { id: row.id }, data: { status: "RETIRED" } });
  await auditAdmin(auth, "payroll.rules_retired", { targetType: "PAY_RULE_SET", targetId: row.id, summary: `Retired pay rules "${row.name}"` });
  return NextResponse.json({ ok: true });
}
