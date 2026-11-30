import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { jsonError } from "@/lib/api";
import { auditAdmin } from "@/lib/server/audit";
import { NES_LEAVE_NOTE } from "@/lib/hr";
import { actorName, dateOnly, leaveBalancesFor, requireEmployee } from "@/lib/server/hr";

export const dynamic = "force-dynamic";

export async function GET(_req: Request, { params }: { params: { id: string } }) {
  const r = await requireEmployee(params.id, { hr: true });
  if ("error" in r) return r.error;
  return NextResponse.json({ ...(await leaveBalancesFor(r.guard)), nesNote: NES_LEAVE_NOTE, employmentType: r.guard.employmentType });
}

const opening = z.object({ hours: z.number().min(-2000).max(5000), asAt: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) }).nullable().optional();
const putSchema = z.object({ ANNUAL: opening, PERSONAL: opening }).strict();

/** Set (or clear, with null) the opening balances, in hours, as at a date. */
export async function PUT(req: Request, { params }: { params: { id: string } }) {
  const r = await requireEmployee(params.id, { hr: true });
  if ("error" in r) return r.error;
  const { auth, guard } = r;
  const parsed = putSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return jsonError(parsed.error.issues[0]?.message || "validation", 400);
  const changed: string[] = [];
  for (const type of ["ANNUAL", "PERSONAL"] as const) {
    const v = parsed.data[type];
    if (v === undefined) continue;
    changed.push(type);
    if (v === null) { await prisma.leaveBalance.deleteMany({ where: { guardId: guard.id, type } }); continue; }
    const data = { openingHours: v.hours, asAt: dateOnly(v.asAt)!, updatedBy: actorName(auth) };
    await prisma.leaveBalance.upsert({ where: { guardId_type: { guardId: guard.id, type } }, update: data, create: { ...data, companyId: auth.companyId, guardId: guard.id, type } });
  }
  if (changed.length) {
    await auditAdmin(auth, "hr.leave_balance_updated", {
      targetType: "GUARD", targetId: guard.id,
      summary: `Set opening leave balances for ${guard.firstName} ${guard.lastName} (${changed.map((c) => c.toLowerCase()).join(", ")})`,
      meta: { types: changed, values: parsed.data },
    });
  }
  return NextResponse.json({ ...(await leaveBalancesFor(guard)), nesNote: NES_LEAVE_NOTE, employmentType: guard.employmentType });
}
