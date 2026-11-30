"use client";
import * as React from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckCircle2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useToast } from "@/components/ui/toast";
import { api } from "@/lib/fetcher";
import { fmtInTz } from "@/lib/date";
import { BackLink } from "@/components/field-ops/guard-site";
import { SafeMarkdown } from "@/components/field-ops/markdown";

interface Order { id: string; siteId: string; siteName: string; title: string; version: number; html: string; changeNote: string | null; publishedAt: string | null; needsAck: boolean; acknowledgedVersion: number | null; acknowledgedAt: string | null }

function Orders() {
  const params = useSearchParams();
  const siteId = params.get("site");
  const qc = useQueryClient();
  const { toast } = useToast();
  const { data, isLoading } = useQuery<{ orders: Order[] }>({ queryKey: ["m-post-orders", siteId], queryFn: () => api(`/api/m/post-orders${siteId ? `?siteId=${siteId}` : ""}`) });
  const [busy, setBusy] = React.useState<string | null>(null);

  async function ack(o: Order) {
    setBusy(o.id);
    try {
      await api(`/api/m/post-orders/${o.id}`, { method: "POST", body: JSON.stringify({ version: o.version }) });
      toast({ title: "Acknowledged", description: o.title, variant: "success" });
      await qc.invalidateQueries({ queryKey: ["m-post-orders"] });
      qc.invalidateQueries({ queryKey: ["m-site"] });
    } catch (e) {
      toast({ title: "Couldn't record that", description: e instanceof Error ? e.message : "", variant: "error" });
      qc.invalidateQueries({ queryKey: ["m-post-orders"] });
    } finally {
      setBusy(null);
    }
  }

  if (isLoading || !data) return <p className="text-muted-foreground">Loading…</p>;
  const pending = data.orders.filter((o) => o.needsAck).length;
  return (
    <div className="space-y-4">
      <BackLink href={siteId ? `/m/site?site=${siteId}` : "/m/site"} label="Site" />
      <h1 className="font-display text-2xl font-bold">Post orders</h1>
      {pending > 0 ? (
        <p className="notice-warn rounded-lg border p-3 text-sm" data-testid="po-pending">Read {pending === 1 ? "this post order" : `these ${pending} post orders`} and acknowledge {pending === 1 ? "it" : "each one"}. You can clock in once they&apos;re acknowledged.</p>
      ) : data.orders.length > 0 ? (
        <p className="flex items-center gap-2 rounded-lg border border-success/40 bg-success/[0.07] p-3 text-sm" data-testid="po-done"><CheckCircle2 className="h-4 w-4 text-success" /> You&apos;re up to date. <Link href="/m" className="ml-auto font-medium underline">Back to Today</Link></p>
      ) : (
        <p className="rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground">No post orders for your locations.</p>
      )}
      {data.orders.map((o) => (
        <article key={o.id} className={o.needsAck ? "rounded-lg border border-warning/60 bg-card p-4" : "rounded-lg border bg-card p-4"} data-testid={`po-${o.title}`}>
          <div className="eyebrow">{o.siteName} · version {o.version}{o.publishedAt ? ` · ${fmtInTz(o.publishedAt, "d MMM yyyy")}` : ""}</div>
          <h2 className="mt-1 text-lg font-semibold">{o.title}</h2>
          {o.needsAck && o.acknowledgedVersion && <p className="mt-1 text-xs text-warning">Updated since you acknowledged version {o.acknowledgedVersion}{o.changeNote ? `: ${o.changeNote}` : ""}.</p>}
          <SafeMarkdown html={o.html} className="mt-3" />
          {o.needsAck ? (
            <Button className="mt-4 h-12 w-full text-base" disabled={busy !== null} onClick={() => ack(o)} data-testid="po-ack">{busy === o.id ? "Saving…" : "I have read and understood this"}</Button>
          ) : (
            <p className="mt-3 text-xs text-muted-foreground">Acknowledged{o.acknowledgedAt ? ` ${fmtInTz(o.acknowledgedAt, "d MMM HH:mm")}` : ""}.</p>
          )}
        </article>
      ))}
    </div>
  );
}

export default function PostOrdersPage() {
  return <React.Suspense fallback={<p className="text-muted-foreground">Loading…</p>}><Orders /></React.Suspense>;
}
