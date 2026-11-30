import { NextResponse } from "next/server";
import { jsonError, requireAdmin } from "@/lib/api";
import { BudgetError, deleteBudget } from "@/lib/server/budgets";

export async function DELETE(_req: Request, { params }: { params: { id: string } }) {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  try {
    await deleteBudget(auth.companyId, params.id);
    return NextResponse.json({ ok: true });
  } catch (e) {
    if (e instanceof BudgetError) return jsonError(e.message, e.status);
    throw e;
  }
}
