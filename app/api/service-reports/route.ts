import { NextResponse } from "next/server";
import { z } from "zod";
import { jsonError, requireAdmin } from "@/lib/api";
import { resolvePeriod } from "@/lib/service-reports";
import { publicBase } from "@/lib/server/documents";
import { buildServiceReport, issueServiceReport } from "@/lib/server/service-reports";

// GET ?clientId&from&to (or &period=week|month&date=yyyy-MM-dd): the live
// report for a client, worked out from the records as they are now.
export async function GET(req: Request) {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  const q = new URL(req.url).searchParams;
  const clientId = q.get("clientId");
  if (!clientId) return jsonError("Choose a client.", 400);
  const range = resolvePeriod({ period: q.get("period"), date: q.get("date"), from: q.get("from"), to: q.get("to") });
  if (!range) return jsonError("Choose a valid period (at most a year).", 400);
  const report = await buildServiceReport(auth.companyId, clientId, range.from, range.to);
  if (!report) return jsonError("not found", 404);
  return NextResponse.json(report);
}

const issueSchema = z.object({
  clientId: z.string().min(1),
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
});

// Issue a report: freeze today's figures and create the client's read-only link.
export async function POST(req: Request) {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  const parsed = issueSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return jsonError("Choose a client and period.", 400);
  const range = resolvePeriod({ from: parsed.data.from, to: parsed.data.to });
  if (!range) return jsonError("Choose a valid period (at most a year).", 400);
  const report = await buildServiceReport(auth.companyId, parsed.data.clientId, range.from, range.to);
  if (!report) return jsonError("not found", 404);
  const row = await issueServiceReport(auth.companyId, auth.session.user.name || "Office", report);
  return NextResponse.json({ id: row.id, issuedAt: row.issuedAt, token: row.publicToken, url: `${publicBase(req)}/r/${row.publicToken}` }, { status: 201 });
}
