"use client";
import * as React from "react";
import Link from "next/link";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft } from "lucide-react";
import { PageHeader } from "@/components/shell/page-header";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { ErrorState, Skeleton } from "@/components/ui/states";
import { api } from "@/lib/fetcher";
import { Pill, Tabs, useAct, type Tone } from "@/components/ops/kit";
import { REQUEST_KIND_LABEL, type RequestKind } from "@/lib/client-portal";

interface Req {
  id: string; kind: RequestKind; details: string; preferredStart: string | null; preferredEnd: string | null; status: string; response: string | null;
  respondedBy: string | null; respondedAt: string | null; createdBy: string; createdAt: string; site: string | null; client: { id: string; name: string };
}

const STATUS: Record<string, { label: string; tone: Tone }> = {
  NEW: { label: "New", tone: "amber" },
  ACKNOWLEDGED: { label: "Acknowledged", tone: "blue" },
  DONE: { label: "Done", tone: "green" },
  DECLINED: { label: "Declined", tone: "grey" },
};
const when = (iso: string) => new Date(iso).toLocaleString("en-AU", { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false });

export default function ClientRequestsPage() {
  const [tab, setTab] = React.useState<"open" | "all">("open");
  const { data, isLoading, isError, refetch } = useQuery<{ requests: Req[]; counts: Record<string, number> }>({
    queryKey: ["client-requests", tab],
    queryFn: () => api(`/api/client-requests${tab === "open" ? "?status=open" : ""}`),
  });
  const open = (data?.counts.NEW ?? 0) + (data?.counts.ACKNOWLEDGED ?? 0);
  return (
    <>
      <PageHeader
        title="Client requests"
        description="Extra guards, changed hours and feedback your clients sent from the client portal. Your reply is shown to them."
        actions={<Button asChild variant="outline"><Link href="/clients"><ArrowLeft className="h-4 w-4" /> Clients</Link></Button>}
      />
      <Tabs value={tab} onChange={setTab} tabs={[{ key: "open", label: "Open", count: open }, { key: "all", label: "All" }]} />
      {isError ? <ErrorState onRetry={() => refetch()} /> : isLoading || !data ? <Skeleton rows={4} /> : data.requests.length === 0 ? (
        <p className="rounded-lg border bg-card px-4 py-8 text-center text-[13px] text-muted-foreground">{tab === "open" ? "No open requests from clients." : "Clients haven't sent any requests yet."}</p>
      ) : (
        <div className="space-y-3">{data.requests.map((r) => <RequestCard key={r.id} r={r} />)}</div>
      )}
    </>
  );
}

function RequestCard({ r }: { r: Req }) {
  const act = useAct();
  const qc = useQueryClient();
  const [reply, setReply] = React.useState(r.response ?? "");
  const s = STATUS[r.status] ?? STATUS.NEW;
  const save = async (status: string, ok: string) => {
    if (await act(() => api(`/api/client-requests/${r.id}`, { method: "PATCH", body: JSON.stringify({ status, response: reply }) }), ok)) qc.invalidateQueries({ queryKey: ["client-requests"] });
  };
  return (
    <section className="rounded-lg border bg-card p-4 text-[13px]">
      <div className="flex flex-wrap items-start gap-2">
        <div className="min-w-0 flex-1">
          <div className="font-medium">{r.client.name}{r.site ? <span className="text-muted-foreground"> · {r.site}</span> : null}</div>
          <div className="text-muted-foreground">{REQUEST_KIND_LABEL[r.kind] ?? r.kind} · from {r.createdBy}, {when(r.createdAt)}</div>
        </div>
        <Pill tone={s.tone}>{s.label}</Pill>
      </div>
      <p className="mt-2 whitespace-pre-wrap">{r.details}</p>
      {(r.preferredStart || r.preferredEnd) && (
        <p className="num mt-1 text-muted-foreground">Wanted: {r.preferredStart ? when(r.preferredStart) : "?"} to {r.preferredEnd ? when(r.preferredEnd) : "?"}</p>
      )}
      <div className="mt-3 space-y-2 border-t pt-3">
        <Textarea aria-label="Reply to the client" placeholder="Reply to the client (they see this in the portal)" value={reply} onChange={(e) => setReply(e.target.value)} rows={2} />
        <div className="flex flex-wrap items-center gap-2">
          {r.status === "NEW" && <Button size="sm" onClick={() => save("ACKNOWLEDGED", "Acknowledged")}>Acknowledge</Button>}
          {r.status !== "DONE" && <Button size="sm" variant={r.status === "NEW" ? "outline" : "default"} onClick={() => save("DONE", "Marked done")}>Mark done</Button>}
          {r.status !== "DECLINED" && r.status !== "DONE" && <Button size="sm" variant="ghost" className="text-destructive" onClick={() => save("DECLINED", "Declined")}>Decline</Button>}
          {(r.status === "DONE" || r.status === "DECLINED") && <Button size="sm" variant="outline" onClick={() => save(r.status, "Reply saved")}>Save reply</Button>}
          {r.respondedBy && <span className="text-[12px] text-muted-foreground">Last updated by {r.respondedBy}{r.respondedAt ? `, ${when(r.respondedAt)}` : ""}</span>}
        </div>
      </div>
    </section>
  );
}
