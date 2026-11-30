import { prisma } from "@/lib/prisma";
import { jsonError, requireOwner } from "@/lib/api";
import { auditAdmin } from "@/lib/server/audit";
import { auditCsv, auditWhere } from "@/lib/server/audit-query";

const MAX_ROWS = 50_000;

// CSV of the filtered audit log (up to 50,000 rows). The export itself is audited.
export async function GET(req: Request) {
  const auth = await requireOwner();
  if ("error" in auth) return auth.error;
  const sp = new URL(req.url).searchParams;
  const filter = { actor: sp.get("actor"), action: sp.get("action"), from: sp.get("from"), to: sp.get("to"), actorType: sp.get("actorType") };
  const where = auditWhere(auth.companyId, filter);
  if ("error" in where) return jsonError(where.error as string, 400);
  const rows = await prisma.auditEvent.findMany({ where, orderBy: [{ at: "desc" }, { id: "desc" }], take: MAX_ROWS });
  await auditAdmin(auth, "export.downloaded", { targetType: "AUDIT_LOG", summary: `Exported ${rows.length} audit events`, meta: { export: "audit_log", rows: rows.length, filter } });
  return new Response(auditCsv(rows), {
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="audit-log-${new Date().toISOString().slice(0, 10)}.csv"`,
      "cache-control": "no-store",
    },
  });
}
