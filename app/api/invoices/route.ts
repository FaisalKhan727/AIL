import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { jsonError, requireAdmin } from "@/lib/api";
import { zDate, zNum, zOptStr, zStr } from "@/lib/server/crud";
import { InvoiceError, createInvoice, invoiceInclude, serialiseInvoice } from "@/lib/server/invoices";

export async function GET() {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  const rows = await prisma.invoice.findMany({ where: { companyId: auth.companyId }, include: invoiceInclude, orderBy: { number: "desc" } });
  return NextResponse.json(rows.map(serialiseInvoice));
}

const schema = z.object({
  clientId: z.string().min(1),
  periodStart: zDate,
  periodEnd: zDate,
  jobIds: z.array(z.string()).max(500).default([]),
  shiftIds: z.array(z.string()).max(2000).default([]),
  extraLines: z.array(z.object({ description: zStr(200), quantity: zNum.positive(), unitPrice: zNum })).max(50).default([]),
  notes: zOptStr(1000),
  detail: z.enum(["PER_SHIFT", "WEEKLY_SUMMARY"]).optional(),
});

export async function POST(req: Request) {
  const auth = await requireAdmin();
  if ("error" in auth) return auth.error;
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return jsonError(parsed.error.issues[0]?.message || "validation", 400);
  try {
    const invoice = await createInvoice(auth.companyId, parsed.data);
    return NextResponse.json({ id: invoice.id, number: invoice.number }, { status: 201 });
  } catch (e) {
    if (e instanceof InvoiceError) return jsonError(e.message, e.status);
    throw e;
  }
}
