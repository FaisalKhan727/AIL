import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireAdmin } from "@/lib/api";
import { docLabel } from "@/lib/billing";
import { acceptanceMode } from "@/lib/client-timesheets";
import { querySelect } from "@/lib/server/client-timesheets";

/**
 * Clients' requests to adjust the hours on worked shifts (client portal →
 * Timesheets), for the console's Requests → Client queries tab and the
 * client's own dialog. ?status=all for decided ones too; ?clientId= for one client.
 */
export async function GET(req: Request) {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  const sp = new URL(req.url).searchParams;
  const all = sp.get("status") === "all";
  const clientId = sp.get("clientId");
  const rows = await prisma.clientHoursQuery.findMany({
    where: { companyId: auth.companyId, ...(all ? {} : { status: "OPEN" }), ...(clientId ? { clientId } : {}) },
    select: {
      ...querySelect,
      shift: {
        select: {
          id: true, startAt: true, endAt: true, clockInAt: true, clockOutAt: true, clockInMethod: true, workedStart: true, workedEnd: true, breakMins: true, tsStatus: true, payRunId: true, invoiceId: true,
          site: { select: { name: true, clientId: true } }, guard: { select: { firstName: true, lastName: true } },
        },
      },
    },
    orderBy: [{ status: "asc" }, { createdAt: all ? "desc" : "asc" }],
    take: 300,
  });
  const [clients, invoices] = await Promise.all([
    prisma.client.findMany({ where: { companyId: auth.companyId, id: { in: Array.from(new Set(rows.map((r) => r.clientId))) } }, select: { id: true, name: true } }),
    prisma.invoice.findMany({ where: { companyId: auth.companyId, id: { in: rows.map((r) => r.shift.invoiceId).filter((x): x is string => Boolean(x)) } }, select: { id: true, prefix: true, number: true, status: true } }),
  ]);
  const client = new Map(clients.map((c) => [c.id, c.name]));
  const invoice = new Map(invoices.map((i) => [i.id, { id: i.id, label: docLabel(i.prefix, i.number), status: i.status }]));
  return NextResponse.json({
    queries: rows.map(({ shift, ...q }) => ({
      ...q,
      clientName: client.get(q.clientId) ?? "",
      mode: acceptanceMode(shift),
      shift: {
        id: shift.id, startAt: shift.startAt, endAt: shift.endAt, clockInAt: shift.clockInAt, clockOutAt: shift.clockOutAt, clockInMethod: shift.clockInMethod,
        workedStart: shift.workedStart, workedEnd: shift.workedEnd, breakMins: shift.breakMins, tsStatus: shift.tsStatus, inPayRun: Boolean(shift.payRunId),
        invoice: shift.invoiceId ? invoice.get(shift.invoiceId) ?? null : null,
        siteName: shift.site.name, guardName: shift.guard ? `${shift.guard.firstName} ${shift.guard.lastName}` : null,
      },
    })),
  });
}
