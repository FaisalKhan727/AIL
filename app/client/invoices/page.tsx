"use client";
import { useQuery } from "@tanstack/react-query";
import { ExternalLink } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ErrorState, Skeleton } from "@/components/ui/states";
import { api } from "@/lib/fetcher";
import { money } from "@/lib/ops";
import { Panel, Stat, StatusPill } from "@/components/ops/kit";
import { Empty, PortalHeading, StatGrid, useFormat } from "@/components/client-portal/shell";

interface Docs {
  invoices: { id: string; label: string; status: string; issuedAt: string | null; dueAt: string | null; periodStart: string; periodEnd: string; total: number; amountPaid: number; balance: number; url: string }[];
  quotes: { id: string; label: string; status: string; siteName: string | null; description: string | null; validUntil: string; total: number; weekly: number | null; canAnswer: boolean; url: string }[];
  totals: { outstanding: number };
}

export default function ClientInvoices() {
  const f = useFormat();
  const { data, isLoading, isError, refetch } = useQuery<Docs>({ queryKey: ["client-documents"], queryFn: () => api(`/api/client/documents`) });
  if (isError) return <ErrorState onRetry={() => refetch()} />;
  if (isLoading || !data) return <Skeleton rows={8} />;
  const overdue = data.invoices.filter((i) => i.status === "OVERDUE");
  return (
    <>
      <PortalHeading title="Invoices and quotes" description="Invoices we've issued to you and quotes for new work. Open one to view, print or save it as a PDF; accept or decline a quote from its page." />
      <StatGrid>
        <Stat label="Balance outstanding" value={<span className="num">{money(data.totals.outstanding)}</span>} />
        <Stat label="Overdue" value={<span className="num">{overdue.length}</span>} sub={overdue.length ? money(overdue.reduce((n, i) => n + i.balance, 0)) : "nothing overdue"} tone={overdue.length ? "text-destructive" : undefined} />
        <Stat label="Invoices" value={<span className="num">{data.invoices.length}</span>} />
        <Stat label="Quotes awaiting you" value={<span className="num">{data.quotes.filter((q) => q.canAnswer).length}</span>} />
      </StatGrid>
      <div className="space-y-4">
        <Panel title="Invoices">
          {data.invoices.length === 0 ? <Empty>No invoices yet.</Empty> : (
            <div className="-mx-4 overflow-x-auto px-4">
              <table className="w-full min-w-[640px] text-[13px]">
                <thead className="text-left text-[12px] text-muted-foreground"><tr><th className="h-8 font-medium">Invoice</th><th className="font-medium">Period</th><th className="font-medium">Due</th><th className="text-right font-medium">Total</th><th className="text-right font-medium">Balance</th><th className="pl-3 font-medium">Status</th><th /></tr></thead>
                <tbody>
                  {data.invoices.map((i) => (
                    <tr key={i.id} className="h-11 border-t" data-testid="invoice-row">
                      <td className="num font-medium">{i.label}</td>
                      <td className="text-muted-foreground">{f.ymd(i.periodStart.slice(0, 10))} – {f.ymd(i.periodEnd.slice(0, 10))}</td>
                      <td>{f.date(i.dueAt)}</td>
                      <td className="num text-right">{money(i.total)}</td>
                      <td className="num text-right font-medium">{money(i.balance)}</td>
                      <td className="pl-3"><StatusPill status={i.status} /></td>
                      <td className="text-right"><Button asChild size="sm" variant="ghost"><a href={i.url} target="_blank" rel="noopener noreferrer"><ExternalLink /> View</a></Button></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Panel>
        <Panel title="Quotes">
          {data.quotes.length === 0 ? <Empty>No quotes yet. Need more cover? Send us a request.</Empty> : (
            <ul className="-my-2 divide-y">
              {data.quotes.map((q) => (
                <li key={q.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 py-2.5 text-[13px]" data-testid="quote-row">
                  <div className="w-24 num font-medium">{q.label}</div>
                  <div className="min-w-0 flex-1 max-sm:basis-full"><div className="font-medium">{q.siteName || q.description || "Security services"}</div><div className="text-muted-foreground">Valid until {f.ymd(q.validUntil)}</div></div>
                  <div className="num w-40 text-right">{money(q.total)}{q.weekly !== null && <div className="text-[12px] text-muted-foreground">{money(q.weekly)} a week</div>}</div>
                  <StatusPill status={q.status} />
                  <Button asChild size="sm" variant={q.canAnswer ? "default" : "ghost"}><a href={q.url} target="_blank" rel="noopener noreferrer">{q.canAnswer ? "Review and respond" : "View"}</a></Button>
                </li>
              ))}
            </ul>
          )}
        </Panel>
      </div>
    </>
  );
}
