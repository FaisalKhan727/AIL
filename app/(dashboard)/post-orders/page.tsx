"use client";
import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import { PageHeader } from "@/components/shell/page-header";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { DataTable, Pill, useAct } from "@/components/ops/kit";
import { api } from "@/lib/fetcher";
import { fmtInTz } from "@/lib/date";
import { FORMAT_HINT } from "@/lib/field-ops/post-orders";

interface Order { id: string; siteId: string; siteName: string; title: string; active: boolean; version: number; publishedAt: string | null; publishedBy: string | null; acksForCurrent: number }

export default function PostOrdersPage() {
  const router = useRouter();
  const act = useAct();
  const [siteId, setSiteId] = React.useState("");
  const { data, isLoading, isError, refetch } = useQuery<{ sites: { id: string; name: string }[]; orders: Order[] }>({ queryKey: ["post-orders", siteId], queryFn: () => api(`/api/post-orders${siteId ? `?siteId=${siteId}` : ""}`) });
  const [draft, setDraft] = React.useState<{ siteId: string; title: string; body: string } | null>(null);

  return (
    <>
      <PageHeader
        title="Post orders"
        description="Standing instructions for each location. Staff read and acknowledge them in the staff app before their first clock-in there, and again after each new version."
        actions={<Button onClick={() => setDraft({ siteId: siteId || data?.sites[0]?.id || "", title: "", body: "" })}><Plus /> New post order</Button>}
      />
      <Select aria-label="Location" className="mb-3 w-64" value={siteId} onChange={(e) => setSiteId(e.target.value)}>
        <option value="">All locations</option>
        {data?.sites.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
      </Select>
      <DataTable<Order>
        loading={isLoading} error={isError} onRetry={() => refetch()} rows={data?.orders ?? []} pageSize={25}
        empty="No post orders yet. Add the instructions guards need at each location."
        onRow={(r) => router.push(`/post-orders/${r.id}`)}
        cols={[
          { h: "Title", c: (r) => <Link href={`/post-orders/${r.id}`} className="font-medium hover:underline">{r.title}</Link> },
          { h: "Location", c: (r) => r.siteName },
          { h: "Version", c: (r) => <span className="num">{r.version}</span> },
          { h: "Published", c: (r) => (r.publishedAt ? <span className="num">{fmtInTz(r.publishedAt, "d MMM yyyy")}<span className="block text-[12px] text-muted-foreground">{r.publishedBy}</span></span> : "—") },
          { h: "Acknowledged (current version)", c: (r) => <span className="num">{r.acksForCurrent}</span> },
          { h: "", c: (r) => (r.active ? null : <Pill tone="grey">Retired</Pill>) },
        ]}
      />
      <Dialog open={Boolean(draft)} onOpenChange={(o) => { if (!o) setDraft(null); }}>
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle>New post order</DialogTitle>
            <DialogDescription>Published as version 1. Everyone rostered at the location must acknowledge it before clocking in.</DialogDescription>
          </DialogHeader>
          {draft && (
            <div className="space-y-3">
              <div className="space-y-1.5"><Label htmlFor="po-site">Location</Label>
                <Select id="po-site" value={draft.siteId} onChange={(e) => setDraft({ ...draft, siteId: e.target.value })}>{data?.sites.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</Select>
              </div>
              <div className="space-y-1.5"><Label htmlFor="po-title">Title</Label><Input id="po-title" placeholder="e.g. Night shift duties" value={draft.title} onChange={(e) => setDraft({ ...draft, title: e.target.value })} /></div>
              <div className="space-y-1.5"><Label htmlFor="po-body">Instructions</Label><Textarea id="po-body" rows={12} value={draft.body} onChange={(e) => setDraft({ ...draft, body: e.target.value })} /><p className="text-[12px] text-muted-foreground">{FORMAT_HINT}</p></div>
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setDraft(null)}>Cancel</Button>
            <Button onClick={async () => {
              let id = "";
              if (draft && await act(async () => { id = (await api<{ id: string }>(`/api/post-orders`, { method: "POST", body: JSON.stringify(draft) })).id; }, "Published")) { setDraft(null); router.push(`/post-orders/${id}`); }
            }}>Publish</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
