import { notFound } from "next/navigation";
import { getDocSettings } from "@/lib/server/documents";
import { serviceReportByToken, type ServiceReportData } from "@/lib/server/service-reports";
import { A4_CSS } from "@/components/invoicing/document";
import { PrintBar } from "@/components/invoicing/print-bar";
import { ServiceReportView } from "@/components/service-reports/report-view";

// Public: the client's copy of an issued service report. The token opens
// only this report, exactly as it was when issued.
export const dynamic = "force-dynamic";
export const metadata = { title: "Service report", robots: { index: false, follow: false }, referrer: "no-referrer" };

export default async function ClientServiceReport({ params }: { params: { token: string } }) {
  const row = await serviceReportByToken(params.token);
  if (!row) notFound();
  const settings = await getDocSettings(row.companyId);
  const report = row.snapshot as unknown as ServiceReportData & object;
  return (
    <main className="doc-page">
      <style dangerouslySetInnerHTML={{ __html: A4_CSS }} />
      <PrintBar />
      <ServiceReportView report={report} template={settings.template} profile={settings.profile} logo={settings.logo} issued={{ issuedAt: row.issuedAt.toISOString(), issuedBy: row.issuedBy }} />
    </main>
  );
}
