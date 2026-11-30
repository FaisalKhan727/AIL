import { notFound } from "next/navigation";
import { prisma } from "@/lib/prisma";
import { invoiceInclude, serialiseInvoice } from "@/lib/server/invoices";
import { getDocSettings, invoiceDoc } from "@/lib/server/documents";
import { A4_CSS, DocumentView } from "@/components/invoicing/document";
import { PrintBar } from "@/components/invoicing/print-bar";

// Public: the client's copy of an issued invoice. The token opens only this
// invoice; drafts and voided invoices have no token.
export const dynamic = "force-dynamic";
export const metadata = { title: "Tax invoice", robots: { index: false, follow: false }, referrer: "no-referrer" };

export default async function ClientInvoice({ params }: { params: { token: string } }) {
  if (!/^[A-Za-z0-9_-]{20,100}$/.test(params.token)) notFound();
  const inv = await prisma.invoice.findUnique({ where: { publicToken: params.token }, include: invoiceInclude });
  if (!inv || inv.status === "DRAFT" || inv.status === "VOID") notFound();
  const settings = await getDocSettings(inv.companyId);
  const s = serialiseInvoice(inv);
  return (
    <main className="doc-page">
      <style dangerouslySetInnerHTML={{ __html: A4_CSS }} />
      <PrintBar />
      <DocumentView doc={invoiceDoc(s, settings.tz)} template={settings.template} profile={settings.profile} logo={settings.logo} />
    </main>
  );
}
