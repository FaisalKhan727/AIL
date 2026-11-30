import { NextResponse } from "next/server";
import { z } from "zod";
import { jsonError, requireAdmin } from "@/lib/api";
import { copyForward } from "@/lib/server/budgets";

const schema = z.object({
  period: z.enum(["MONTH", "WEEK"]),
  periodStart: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Dates are yyyy-mm-dd").refine((s) => !Number.isNaN(Date.parse(s)), "Not a date"),
});

// "Same as last month": copy the previous period's budgets into this one,
// leaving any already set alone.
export async function POST(req: Request) {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return jsonError(parsed.error.issues[0]?.message || "validation", 400);
  return NextResponse.json(await copyForward(auth.companyId, auth.session.user.name || "Admin", parsed.data.period, parsed.data.periodStart));
}
