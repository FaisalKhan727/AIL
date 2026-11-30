import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { jsonError, requireAdmin } from "@/lib/api";
import { publicBase } from "@/lib/server/documents";
import { serviceReportsForClient } from "@/lib/server/service-reports";

// Reports issued to a client (?clientId), newest first, with their links.
export async function GET(req: Request) {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  const clientId = new URL(req.url).searchParams.get("clientId");
  if (!clientId) return jsonError("Choose a client.", 400);
  const client = await prisma.client.findFirst({ where: { id: clientId, companyId: auth.companyId }, select: { id: true } });
  if (!client) return jsonError("not found", 404);
  const base = publicBase(req);
  const rows = await serviceReportsForClient(auth.companyId, clientId);
  return NextResponse.json(rows.map((r) => ({ id: r.id, from: r.from, to: r.to, issuedAt: r.issuedAt, issuedBy: r.issuedBy, url: `${base}/r/${r.publicToken}` })));
}
