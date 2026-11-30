import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { jsonError, requireAdmin } from "@/lib/api";
import { zDate } from "@/lib/server/crud";
import { InvoiceError, billableShifts, createInvoice } from "@/lib/server/invoices";
import { log } from "@/lib/log";

const YMD = /^\d{4}-\d{2}-\d{2}$/;

/** Every client with unbilled approved static guarding hours in the period. */
async function summary(companyId: string, from: string, to: string) {
  const { shifts, unratedByClient } = await billableShifts(companyId, null, from, to);
  const ids = Array.from(new Set([...shifts.map((s) => s.clientId), ...Array.from(unratedByClient.keys())]));
  const clients = await prisma.client.findMany({ where: { companyId, id: { in: ids } }, select: { id: true, name: true, invoiceDetail: true, active: true } });
  return clients
    .map((c) => {
      const mine = shifts.filter((s) => s.clientId === c.id);
      return {
        clientId: c.id,
        clientName: c.name,
        active: c.active,
        detail: c.invoiceDetail,
        shiftIds: mine.map((s) => s.id),
        shiftCount: mine.length,
        hours: Math.round(mine.reduce((n, s) => n + s.hours, 0) * 100) / 100,
        amount: Math.round(mine.reduce((n, s) => n + s.amount, 0) * 100) / 100,
        unratedSites: Array.from(unratedByClient.get(c.id) ?? []),
      };
    })
    .sort((a, b) => a.clientName.localeCompare(b.clientName));
}

export async function GET(req: Request) {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  const sp = new URL(req.url).searchParams;
  const from = sp.get("from") ?? "";
  const to = sp.get("to") ?? "";
  if (!YMD.test(from) || !YMD.test(to)) return jsonError("from and to must be yyyy-MM-dd", 400);
  const rows = await summary(auth.companyId, from, to);
  return NextResponse.json({ clients: rows.map(({ shiftIds: _ids, ...r }) => r) });
}

const schema = z.object({
  periodStart: zDate,
  periodEnd: zDate,
  /** Limit to these clients; omitted means every client with billable hours. */
  clientIds: z.array(z.string()).max(500).optional(),
});

/**
 * One draft invoice per client for all their unbilled approved hours in the
 * period, each with the client's own line detail setting.
 */
export async function POST(req: Request) {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return jsonError(parsed.error.issues[0]?.message || "validation", 400);
  const d = parsed.data;
  if (d.periodEnd < d.periodStart) return jsonError("The period ends before it starts.", 400);
  const ymd = (x: Date) => x.toISOString().slice(0, 10);
  const rows = (await summary(auth.companyId, ymd(d.periodStart), ymd(d.periodEnd))).filter((r) => r.shiftCount > 0 && (!d.clientIds || d.clientIds.includes(r.clientId)));
  const results: { clientId: string; clientName: string; ok: boolean; invoiceId?: string; message?: string }[] = [];
  for (const r of rows) {
    try {
      const inv = await createInvoice(auth.companyId, { clientId: r.clientId, periodStart: d.periodStart, periodEnd: d.periodEnd, shiftIds: r.shiftIds, jobIds: [], extraLines: [] });
      results.push({ clientId: r.clientId, clientName: r.clientName, ok: true, invoiceId: inv.id });
    } catch (e) {
      results.push({ clientId: r.clientId, clientName: r.clientName, ok: false, message: e instanceof InvoiceError ? e.message : "Could not create the invoice" });
      if (!(e instanceof InvoiceError)) log.error("invoices.bulk", { err: e });
    }
  }
  return NextResponse.json({ created: results.filter((r) => r.ok).length, results });
}
