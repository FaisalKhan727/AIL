import { notFound, redirect } from "next/navigation";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { currentAdmin } from "@/lib/api";
import { adminNeedsEnrolment } from "@/lib/server/mfa";
import { prisma } from "@/lib/prisma";
import { getDocSettings, quoteDoc, quoteInclude, serialiseQuote } from "@/lib/server/documents";
import { A4_CSS, DocumentView } from "@/components/invoicing/document";
import { PrintBar } from "@/components/invoicing/print-bar";

export const dynamic = "force-dynamic";
export const metadata = { title: "Quote", robots: { index: false, follow: false } };

export default async function PrintQuote({ params, searchParams }: { params: { id: string }; searchParams: { print?: string } }) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.companyId || session.user.role === "GUARD" || session.user.role === "SUBCONTRACTOR") redirect("/login");
  const admin = await currentAdmin(session);
  if (!admin) redirect("/login?expired=1");
  if (await adminNeedsEnrolment(admin.companyId, admin.id)) redirect("/mfa-setup");
  const q = await prisma.quote.findFirst({ where: { id: params.id, companyId: admin.companyId }, include: quoteInclude });
  if (!q) notFound();
  const settings = await getDocSettings(admin.companyId);
  const s = serialiseQuote(q, settings.tz);
  return (
    <main className="doc-page">
      <style dangerouslySetInnerHTML={{ __html: A4_CSS }} />
      <PrintBar back={`/quotes/${q.id}`} backLabel={s.label} autoPrint={searchParams.print === "1"} />
      <DocumentView doc={quoteDoc(s, settings.tz)} template={settings.template} profile={settings.profile} logo={settings.logo} />
    </main>
  );
}
