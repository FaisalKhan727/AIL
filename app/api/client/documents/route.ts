import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireClient } from "@/lib/api";
import { invoiceInclude, serialiseInvoice } from "@/lib/server/invoices";
import { newPublicToken, quoteInclude, serialiseQuote } from "@/lib/server/documents";
import { guarded, portalScope } from "@/lib/server/client-portal";

// The client's issued invoices (never drafts or voided ones) and the quotes
// sent to them. Each links to the existing client view (/i/<token>,
// /q/<token>), where a quote is accepted or declined.
export async function GET() {
  const auth = await requireClient();
  if ("error" in auth) return auth.error;
  return guarded(async () => {
    const scope = await portalScope(auth);
    const [invoices, quotes] = await Promise.all([
      prisma.invoice.findMany({
        where: { companyId: auth.companyId, clientId: auth.clientId, status: { notIn: ["DRAFT", "VOID"] } },
        include: invoiceInclude,
        orderBy: [{ issuedAt: "desc" }, { number: "desc" }],
        take: 300,
      }),
      prisma.quote.findMany({
        where: { companyId: auth.companyId, clientId: auth.clientId, status: { not: "DRAFT" } },
        include: quoteInclude,
        orderBy: { createdAt: "desc" },
        take: 100,
      }),
    ]);
    // Invoices issued before view links existed get one now, so every
    // issued invoice can be opened.
    for (const inv of invoices) {
      if (!inv.publicToken) {
        inv.publicToken = newPublicToken();
        await prisma.invoice.update({ where: { id: inv.id }, data: { publicToken: inv.publicToken } });
      }
    }
    return NextResponse.json({
      invoices: invoices.map((row) => {
        const s = serialiseInvoice(row);
        return {
          id: s.id, label: s.label, status: s.displayStatus, issuedAt: s.issuedAt, dueAt: s.dueAt, paidAt: s.paidAt,
          periodStart: s.periodStart, periodEnd: s.periodEnd, subtotal: s.subtotal, gst: s.gst, total: s.total, amountPaid: s.amountPaid, balance: s.balance,
          url: `/i/${row.publicToken}`,
        };
      }),
      quotes: quotes.map((row) => {
        const q = serialiseQuote(row, scope.tz);
        return {
          id: q.id, label: q.label, status: q.displayStatus, siteName: q.siteName, description: q.description, validUntil: q.validUntil.toISOString().slice(0, 10),
          sentAt: q.sentAt, total: q.total, weekly: q.weekly?.total ?? null, canAnswer: q.displayStatus === "SENT",
          url: `/q/${q.publicToken}`,
        };
      }),
      totals: {
        outstanding: Math.round(invoices.map(serialiseInvoice).reduce((n, i) => n + (i.status === "SENT" ? i.balance : 0), 0) * 100) / 100,
      },
    });
  });
}
