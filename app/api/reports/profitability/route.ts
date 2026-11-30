import { NextResponse } from "next/server";
import { jsonError, requireAdmin } from "@/lib/api";
import { daysBetween } from "@/lib/profitability";
import { profitabilityReport } from "@/lib/server/profitability";

const YMD = /^\d{4}-\d{2}-\d{2}$/;

// Profitability for local dates start..end (inclusive): labour cost from the
// award engine, revenue from bill rates, by client, location, employee and
// week, beside invoiced revenue and paid payroll.
export async function GET(req: Request) {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  const q = new URL(req.url).searchParams;
  const start = q.get("start") ?? "", end = q.get("end") ?? "";
  if (!YMD.test(start) || !YMD.test(end) || Number.isNaN(Date.parse(start)) || Number.isNaN(Date.parse(end))) return jsonError("Give start and end as yyyy-mm-dd.");
  if (end < start) return jsonError("The range ends before it starts.");
  if (daysBetween(start, end) > 400) return jsonError("Choose a range of up to 13 months.");
  return NextResponse.json(await profitabilityReport(auth.companyId, start, end));
}
