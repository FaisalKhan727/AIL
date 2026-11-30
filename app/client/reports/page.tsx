"use client";
import { useQuery } from "@tanstack/react-query";
import { ExternalLink } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ErrorState, Skeleton } from "@/components/ui/states";
import { api } from "@/lib/fetcher";
import { Panel } from "@/components/ops/kit";
import { Empty, PortalHeading, useFormat } from "@/components/client-portal/shell";

interface Resp { reports: { id: string; from: string; to: string; issuedAt: string; url: string | null }[] }

export default function ClientReports() {
  const f = useFormat();
  const { data, isLoading, isError, refetch } = useQuery<Resp>({ queryKey: ["client-service-reports"], queryFn: () => api(`/api/client/service-reports`) });
  if (isError) return <ErrorState onRetry={() => refetch()} />;
  if (isLoading || !data) return <Skeleton rows={5} />;
  return (
    <>
      <PortalHeading title="Service reports" description="Reports we've issued on the service at your locations: hours delivered, on-time starts, incidents, alarm and patrol response, and inspections. Open one to view, print or save it as a PDF." />
      <Panel title="Issued reports">
        {data.reports.length === 0 ? <Empty>No service reports issued yet.</Empty> : (
          <ul className="divide-y">
            {data.reports.map((r) => (
              <li key={r.id} className="flex flex-wrap items-center gap-3 py-2.5 text-[13px]" data-testid="report-row">
                <div className="min-w-0 flex-1">
                  <div className="font-medium">{f.date(r.from)} to {f.date(r.to)}</div>
                  <div className="text-muted-foreground">Issued {f.date(r.issuedAt)}</div>
                </div>
                {r.url && <Button size="sm" variant="outline" asChild><a href={r.url} target="_blank" rel="noreferrer"><ExternalLink /> Open</a></Button>}
              </li>
            ))}
          </ul>
        )}
      </Panel>
    </>
  );
}
