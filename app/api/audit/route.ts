import { NextResponse } from "next/server";
import { jsonError, requireOwner } from "@/lib/api";
import { auditPage, auditWhere } from "@/lib/server/audit-query";

// The company's audit log, newest first. Owners only. Read-only: there is no
// endpoint that edits or deletes audit events.
export async function GET(req: Request) {
  const auth = await requireOwner();
  if ("error" in auth) return auth.error;
  const sp = new URL(req.url).searchParams;
  const where = auditWhere(auth.companyId, { actor: sp.get("actor"), action: sp.get("action"), from: sp.get("from"), to: sp.get("to"), actorType: sp.get("actorType") });
  if ("error" in where) return jsonError(where.error as string, 400);
  const limit = Math.min(200, Math.max(1, Number(sp.get("limit")) || 50));
  return NextResponse.json(await auditPage(where, sp.get("cursor"), limit));
}
