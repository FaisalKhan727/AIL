import { notFound, redirect } from "next/navigation";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { currentAdmin } from "@/lib/api";
import { adminNeedsEnrolment } from "@/lib/server/mfa";
import { resolvePeriod } from "@/lib/service-reports";
import { getDocSettings } from "@/lib/server/documents";
import { buildServiceReport } from "@/lib/server/service-reports";
import { A4_CSS } from "@/components/invoicing/document";
import { PrintBar } from "@/components/invoicing/print-bar";
import { ServiceReportView } from "@/components/service-reports/report-view";

export const dynamic = "force-dynamic";
export const metadata = { title: "Service report", robots: { index: false, follow: false } };

// The live report for a client and period, printed or saved as PDF from the browser.
export default async function PrintServiceReport({ params, searchParams }: { params: { clientId: string }; searchParams: { from?: string; to?: string; print?: string } }) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.companyId || session.user.role === "GUARD" || session.user.role === "SUBCONTRACTOR") redirect("/login");
  const admin = await currentAdmin(session);
  if (!admin) redirect("/login?expired=1");
  if (await adminNeedsEnrolment(admin.companyId, admin.id)) redirect("/mfa-setup");
  const range = resolvePeriod({ from: searchParams.from, to: searchParams.to });
  if (!range) notFound();
  const [report, settings] = await Promise.all([buildServiceReport(admin.companyId, params.clientId, range.from, range.to), getDocSettings(admin.companyId)]);
  if (!report) notFound();
  return (
    <main className="doc-page">
      <style dangerouslySetInnerHTML={{ __html: A4_CSS }} />
      <PrintBar back={`/service-reports?clientId=${report.client.id}&from=${range.from}&to=${range.to}`} backLabel="Service reports" autoPrint={searchParams.print === "1"} />
      <ServiceReportView report={report} template={settings.template} profile={settings.profile} logo={settings.logo} />
    </main>
  );
}
