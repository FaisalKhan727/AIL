import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { jsonError, requireAdmin } from "@/lib/api";
import { actorName } from "@/lib/server/crud";
import { LH_STATES, LICENCE_FORMAT, REGISTER_URL } from "@/lib/labour-hire";
import { runLicenceCheck } from "@/lib/server/labour-hire";

const load = (id: string, companyId: string) => prisma.subcontractor.findFirst({ where: { id, companyId } });

export async function GET(_req: Request, { params }: { params: { id: string } }) {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  const sub = await load(params.id, auth.companyId);
  if (!sub) return jsonError("not found", 404);
  const licences = await prisma.labourHireLicence.findMany({ where: { subcontractorId: sub.id }, orderBy: { state: "asc" } });
  return NextResponse.json({ licences, registers: REGISTER_URL, abn: { abn: sub.abn, status: sub.abnStatus, entityName: sub.abnEntityName, checkedAt: sub.abnCheckedAt } });
}

const schema = z.discriminatedUnion("action", [
  // Add or update a state's licence, then check it.
  z.object({ action: z.literal("save"), state: z.enum(LH_STATES), licenceNumber: z.string().trim().max(40).optional() }),
  z.object({ action: z.literal("check"), licenceId: z.string().min(1) }),
  // SA / ACT, or when a register is down: what a person saw on the register.
  z.object({ action: z.literal("record"), licenceId: z.string().min(1), status: z.enum(["ACTIVE", "EXPIRED", "SUSPENDED", "CANCELLED", "NOT_FOUND"]), expiresAt: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), evidence: z.string().trim().min(5, "Say what you saw and where").max(1000) }),
  z.object({ action: z.literal("remove"), licenceId: z.string().min(1) }),
]);

export async function POST(req: Request, { params }: { params: { id: string } }) {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  const sub = await load(params.id, auth.companyId);
  if (!sub) return jsonError("not found", 404);
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return jsonError(parsed.error.issues[0]?.message || "validation", 400);
  const d = parsed.data;
  const who = actorName(auth);

  if (d.action === "save") {
    const num = d.licenceNumber?.toUpperCase() || null;
    const fmt = LICENCE_FORMAT[d.state];
    if (num && fmt && !fmt.test(num)) return jsonError(`${d.state} licence numbers look like ${d.state === "VIC" ? "VICLHL01163" : "LHL-02181-X7P0X"}.`, 400);
    if (!num && d.state === "VIC" && !sub.abn) return jsonError("Add the licence number, or the subcontractor's ABN, to check the Victorian register.", 400);
    const lic = await prisma.labourHireLicence.upsert({
      where: { subcontractorId_state: { subcontractorId: sub.id, state: d.state } },
      update: { licenceNumber: num },
      create: { companyId: auth.companyId, subcontractorId: sub.id, state: d.state, licenceNumber: num },
    });
    return NextResponse.json(await runLicenceCheck(lic.id, who), { status: 201 });
  }
  const lic = await prisma.labourHireLicence.findFirst({ where: { id: d.licenceId, subcontractorId: sub.id } });
  if (!lic) return jsonError("not found", 404);
  if (d.action === "check") return NextResponse.json(await runLicenceCheck(lic.id, who));
  if (d.action === "remove") { await prisma.labourHireLicence.delete({ where: { id: lic.id } }); return NextResponse.json({ ok: true }); }
  const row = await prisma.labourHireLicence.update({
    where: { id: lic.id },
    data: { status: d.status, expiresAt: d.expiresAt ? new Date(`${d.expiresAt}T00:00:00.000Z`) : null, evidence: d.evidence, source: `Checked on the register by ${who}`, checkedAt: new Date(), checkedBy: who },
  });
  return NextResponse.json(row);
}
