import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { jsonError } from "@/lib/api";
import { auditAdmin } from "@/lib/server/audit";
import { checklistProgress } from "@/lib/hr";
import { requireEmployee, startChecklist, syncDetectedItems, ymd } from "@/lib/server/hr";

export const dynamic = "force-dynamic";

async function load(guardId: string) {
  await syncDetectedItems(guardId);
  const items = await prisma.hrChecklistItem.findMany({ where: { guardId }, orderBy: [{ kind: "asc" }, { position: "asc" }] });
  const pick = (kind: "ONBOARDING" | "OFFBOARDING") => {
    const rows = items.filter((i) => i.kind === kind);
    return { started: rows.length > 0, progress: checklistProgress(rows), items: rows.map((i) => ({ ...i, dueAt: ymd(i.dueAt) })) };
  };
  return { onboarding: pick("ONBOARDING"), offboarding: pick("OFFBOARDING") };
}

export async function GET(_req: Request, { params }: { params: { id: string } }) {
  const r = await requireEmployee(params.id, { hr: true });
  if ("error" in r) return r.error;
  return NextResponse.json(await load(r.guard.id));
}

const startSchema = z.object({ kind: z.enum(["ONBOARDING", "OFFBOARDING"]), from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional() });

/** Start (or top up from the template) the employee's onboarding or offboarding checklist. */
export async function POST(req: Request, { params }: { params: { id: string } }) {
  const r = await requireEmployee(params.id, { hr: true });
  if ("error" in r) return r.error;
  const parsed = startSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return jsonError("Choose onboarding or offboarding", 400);
  const { kind, from } = parsed.data;
  const added = await startChecklist(r.guard, kind, from ? new Date(`${from}T00:00:00.000Z`) : new Date());
  if (added) {
    await auditAdmin(r.auth, "hr.checklist_started", {
      targetType: "GUARD", targetId: r.guard.id,
      summary: `Started ${kind.toLowerCase()} for ${r.guard.firstName} ${r.guard.lastName} (${added} items)`,
      meta: { kind, items: added },
    });
  }
  return NextResponse.json(await load(r.guard.id), { status: added ? 201 : 200 });
}
