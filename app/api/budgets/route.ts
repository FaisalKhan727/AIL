import { NextResponse } from "next/server";
import { z } from "zod";
import { jsonError, requireAdmin } from "@/lib/api";
import { BudgetError, SCOPES, budgetReport, saveBudget, serialiseBudget } from "@/lib/server/budgets";
import { getPaySettings } from "@/lib/server/payroll";
import { bucketOf, localDate } from "@/lib/profitability";

const ymd = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Dates are yyyy-mm-dd").refine((s) => !Number.isNaN(Date.parse(s)), "Not a date");
const period = z.enum(["MONTH", "WEEK"]);
const amount = z.number().finite().min(0).max(100_000_000).nullable();

// Budget vs actual vs forecast for one period (?period=MONTH&start=yyyy-mm-dd,
// default the current one).
export async function GET(req: Request) {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  const q = new URL(req.url).searchParams;
  const p = period.safeParse(q.get("period") ?? "MONTH");
  if (!p.success) return jsonError("period is MONTH or WEEK");
  let start = q.get("start");
  if (start && !ymd.safeParse(start).success) return jsonError("start is yyyy-mm-dd");
  if (!start) start = localDate(new Date(), (await getPaySettings(auth.companyId)).tz);
  return NextResponse.json(await budgetReport(auth.companyId, p.data, bucketOf(start, p.data)));
}

const schema = z.object({
  scope: z.enum(SCOPES),
  scopeId: z.string().min(1).max(64).nullable().default(null),
  period,
  periodStart: ymd,
  hours: amount.default(null),
  labourCost: amount.default(null),
  revenue: amount.default(null),
  marginPct: z.number().finite().min(-100).max(100).nullable().default(null),
  notes: z.string().max(500).default(""),
});

// Set one budget, or clear it when every figure is empty.
export async function PUT(req: Request) {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return jsonError(parsed.error.issues[0]?.message || "validation", 400);
  try {
    const b = await saveBudget(auth.companyId, auth.session.user.name || "Admin", parsed.data);
    return NextResponse.json({ budget: b ? serialiseBudget(b) : null });
  } catch (e) {
    if (e instanceof BudgetError) return jsonError(e.message, e.status);
    throw e;
  }
}
