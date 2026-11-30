import { notFound } from "next/navigation";
import { prisma } from "@/lib/prisma";
import { getDocSettings, quoteDoc, quoteInclude, serialiseQuote } from "@/lib/server/documents";
import { A4_CSS, DocumentView } from "@/components/invoicing/document";
import { PrintBar } from "@/components/invoicing/print-bar";
import { QuoteAnswer } from "@/components/quotes/answer-form";

// Public: a client reading, accepting or declining a quote. The token opens
// only this quote; drafts aren't visible until sent.
export const dynamic = "force-dynamic";
export const metadata = { title: "Quotation", robots: { index: false, follow: false }, referrer: "no-referrer" };

export default async function ClientQuote({ params }: { params: { token: string } }) {
  if (!/^[A-Za-z0-9_-]{20,100}$/.test(params.token)) notFound();
  const q = await prisma.quote.findUnique({ where: { publicToken: params.token }, include: quoteInclude });
  if (!q || q.status === "DRAFT") notFound();
  if (!q.viewedAt) await prisma.quote.updateMany({ where: { id: q.id, viewedAt: null }, data: { viewedAt: new Date() } });
  const settings = await getDocSettings(q.companyId);
  const s = serialiseQuote(q, settings.tz);
  const from = settings.profile.tradingName || settings.profile.legalName;
  return (
    <main className="doc-page">
      <style dangerouslySetInnerHTML={{ __html: A4_CSS }} />
      <PrintBar />
      <DocumentView doc={quoteDoc(s, settings.tz)} template={settings.template} profile={settings.profile} logo={settings.logo} />
      <div className="doc-noprint mx-auto mt-4 max-w-[210mm]">
        <QuoteAnswer token={params.token} status={s.displayStatus} from={from} total={s.total} label={s.label} declineReason={q.declineReason} />
      </div>
    </main>
  );
}
