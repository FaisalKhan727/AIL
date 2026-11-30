"use client";
import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import { PageHeader } from "@/components/shell/page-header";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/fetcher";
import { money } from "@/lib/ops";
import { DataTable, Stat, StatusPill, Tabs, auDate, type Col } from "@/components/ops/kit";
import { QuoteEditor } from "@/components/quotes/quote-editor";

interface Quote {
  id: string; label: string; recipientName: string; clientId: string | null; siteName: string | null; validUntil: string; createdAt: string; sentAt: string | null;
  viewedAt: string | null; status: string; displayStatus: string; total: number; convertedAt: string | null;
}
type Filter = "all" | "open" | "accepted" | "closed";

export default function QuotesPage() {
  const qc = useQueryClient();
  const router = useRouter();
  const { data: quotes = [], isLoading, isError, refetch } = useQuery<Quote[]>({ queryKey: ["quotes"], queryFn: () => api(`/api/quotes`) });
  const [open, setOpen] = React.useState(false);
  const [filter, setFilter] = React.useState<Filter>("all");
  const isOpen = (q: Quote) => q.displayStatus === "DRAFT" || q.displayStatus === "SENT";
  const shown = quotes.filter((q) => filter === "all" || (filter === "open" ? isOpen(q) : filter === "accepted" ? q.displayStatus === "ACCEPTED" : q.displayStatus === "DECLINED" || q.displayStatus === "EXPIRED"));
  const sum = (f: (q: Quote) => boolean) => quotes.filter(f).reduce((n, q) => n + q.total, 0);
  const decided = quotes.filter((q) => q.displayStatus === "ACCEPTED" || q.displayStatus === "DECLINED").length;
  const won = quotes.filter((q) => q.displayStatus === "ACCEPTED").length;

  const cols: Col<Quote>[] = [
    { h: "Quote", c: (q) => <Link href={`/quotes/${q.id}`} className="font-mono font-medium hover:underline" onClick={(e) => e.stopPropagation()}>{q.label}</Link> },
    { h: "Client", c: (q) => <>{q.recipientName}{!q.clientId && <span className="ml-1.5 text-xs text-muted-foreground">new</span>}</> },
    { h: "Site", c: (q) => q.siteName ?? <span className="text-muted-foreground">—</span> },
    { h: "Sent", c: (q) => <span className="num text-xs">{auDate(q.sentAt)}{q.viewedAt && q.displayStatus === "SENT" && <span className="ml-1.5 text-muted-foreground">viewed</span>}</span> },
    { h: "Valid until", c: (q) => <span className="num text-xs">{auDate(q.validUntil)}</span> },
    { h: "Total (inc GST)", c: (q) => <span className="num">{money(q.total)}</span>, className: "text-right" },
    { h: "Status", c: (q) => <><StatusPill status={q.displayStatus} />{q.convertedAt && <span className="ml-1.5 text-xs text-muted-foreground">converted</span>}</> },
  ];

  return (
    <>
      <PageHeader title="Quotes" description="Price new work, send it to the client to accept online, and turn an accepted quote into a client with bill rates." actions={<Button onClick={() => setOpen(true)}><Plus className="h-4 w-4" /> New quote</Button>} />
      <div className="mb-4 grid grid-cols-2 gap-px overflow-hidden rounded-lg border bg-border lg:grid-cols-4">
        <Stat label="Awaiting an answer" value={money(sum((q) => q.displayStatus === "SENT"))} sub={`${quotes.filter((q) => q.displayStatus === "SENT").length} sent`} />
        <Stat label="Drafts" value={quotes.filter((q) => q.displayStatus === "DRAFT").length} />
        <Stat label="Accepted" value={money(sum((q) => q.displayStatus === "ACCEPTED"))} tone="text-success" />
        <Stat label="Win rate" value={decided ? `${Math.round((won / decided) * 100)}%` : "—"} sub={decided ? `${won} of ${decided} answered` : undefined} />
      </div>
      <Tabs<Filter> value={filter} onChange={setFilter} tabs={[
        { key: "all", label: "All", count: quotes.length },
        { key: "open", label: "Open", count: quotes.filter(isOpen).length },
        { key: "accepted", label: "Accepted", count: quotes.filter((q) => q.displayStatus === "ACCEPTED").length },
        { key: "closed", label: "Declined or expired", count: quotes.filter((q) => q.displayStatus === "DECLINED" || q.displayStatus === "EXPIRED").length },
      ]} />
      <DataTable loading={isLoading} error={isError} onRetry={() => refetch()} cols={cols} rows={shown} onRow={(q) => router.push(`/quotes/${q.id}`)} empty="No quotes yet." />
      <QuoteEditor open={open} onOpenChange={setOpen} onSaved={(id) => { qc.invalidateQueries({ queryKey: ["quotes"] }); router.push(`/quotes/${id}`); }} />
    </>
  );
}
