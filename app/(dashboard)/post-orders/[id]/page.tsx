"use client";
import * as React from "react";
import Link from "next/link";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronLeft } from "lucide-react";
import { PageHeader } from "@/components/shell/page-header";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { ErrorState, Skeleton } from "@/components/ui/states";
import { Pill, Tabs, useAct } from "@/components/ops/kit";
import { SafeMarkdown } from "@/components/field-ops/markdown";
import { api } from "@/lib/fetcher";
import { fmtInTz } from "@/lib/date";
import { FORMAT_HINT, renderMarkdown } from "@/lib/field-ops/post-orders";

interface Detail {
  id: string; siteName: string; title: string; active: boolean; version: number;
  versions: { version: number; body: string; html: string; changeNote: string | null; requireAck: boolean; publishedAt: string; publishedBy: string }[];
  staff: { guardId: string; name: string; acknowledged: boolean; version: number | null; at: string | null; nextShift: string | null }[] | null;
}
type Tab = "current" | "edit" | "staff" | "history";

export default function PostOrderPage({ params }: { params: { id: string } }) {
  const qc = useQueryClient();
  const act = useAct();
  const { data, isLoading, isError, refetch } = useQuery<Detail>({ queryKey: ["post-order", params.id], queryFn: () => api(`/api/post-orders/${params.id}`) });
  const [tab, setTab] = React.useState<Tab>("current");
  const [body, setBody] = React.useState("");
  const [note, setNote] = React.useState("");
  const [requireAck, setRequireAck] = React.useState(true);
  React.useEffect(() => { if (data) setBody(data.versions[0]?.body ?? ""); }, [data]);
  const refresh = () => { qc.invalidateQueries({ queryKey: ["post-order", params.id] }); qc.invalidateQueries({ queryKey: ["post-orders"] }); };

  if (isError) return <ErrorState onRetry={() => refetch()} />;
  if (isLoading || !data) return <Skeleton rows={6} />;
  const cur = data.versions[0];
  const pending = data.staff?.filter((s) => !s.acknowledged).length ?? 0;

  return (
    <>
      <Link href="/post-orders" className="mb-2 inline-flex items-center gap-1 text-[13px] text-muted-foreground hover:text-foreground"><ChevronLeft className="h-4 w-4" /> Post orders</Link>
      <PageHeader
        title={data.title}
        description={`${data.siteName} · version ${data.version}${cur ? ` · published ${fmtInTz(cur.publishedAt, "d MMM yyyy HH:mm")} by ${cur.publishedBy}` : ""}`}
        actions={<Button variant="outline" onClick={() => act(async () => { await api(`/api/post-orders/${data.id}`, { method: "PATCH", body: JSON.stringify({ active: !data.active }) }); refresh(); }, data.active ? "Retired" : "Restored")}>{data.active ? "Retire" : "Restore"}</Button>}
      />
      {!data.active && <p className="mb-3 rounded-md border bg-muted/40 px-3 py-2 text-[13px]">Retired: staff no longer see this or need to acknowledge it.</p>}
      <Tabs<Tab> value={tab} onChange={setTab} tabs={[
        { key: "current", label: "Current version" },
        { key: "edit", label: "Publish a new version" },
        { key: "staff", label: "Acknowledgements", count: pending || undefined },
        { key: "history", label: "History", count: data.versions.length },
      ]} />

      {tab === "current" && cur && <div className="max-w-3xl rounded-lg border bg-card p-5"><SafeMarkdown html={cur.html} /></div>}

      {tab === "edit" && (
        <div className="grid max-w-5xl gap-4 lg:grid-cols-2">
          <div className="space-y-3">
            <Textarea rows={18} value={body} onChange={(e) => setBody(e.target.value)} aria-label="Instructions" data-testid="po-body" />
            <p className="text-[12px] text-muted-foreground">{FORMAT_HINT}</p>
            <Input placeholder="What changed (shown to staff)" value={note} onChange={(e) => setNote(e.target.value)} />
            <label className="flex items-start gap-2 text-[13px]">
              <input type="checkbox" className="mt-0.5" checked={requireAck} onChange={(e) => setRequireAck(e.target.checked)} />
              <span>Staff must acknowledge this version before their next clock-in. Untick only for a minor correction (a typo), so earlier acknowledgements still count.</span>
            </label>
            <Button data-testid="po-publish" onClick={() => act(async () => { await api(`/api/post-orders/${data.id}`, { method: "PATCH", body: JSON.stringify({ body, changeNote: note || null, requireAck }) }); setNote(""); refresh(); setTab("current"); }, `Version ${data.version + 1} published`)}>Publish version {data.version + 1}</Button>
          </div>
          <div className="rounded-lg border bg-card p-4"><div className="eyebrow mb-2">Preview</div><SafeMarkdown html={renderMarkdown(body)} /></div>
        </div>
      )}

      {tab === "staff" && (
        <div className="overflow-hidden rounded-lg border bg-card">
          <table className="w-full text-[13px]">
            <thead className="bg-muted/50 text-left text-[12px] text-muted-foreground"><tr><th className="h-9 px-3 font-medium">Employee</th><th className="px-3 font-medium">Status</th><th className="px-3 font-medium">Acknowledged</th><th className="px-3 font-medium">Next shift here</th></tr></thead>
            <tbody>
              {!data.staff?.length && <tr><td colSpan={4} className="px-3 py-6 text-center text-muted-foreground">Nobody is rostered at {data.siteName} in the last 60 or next 30 days.</td></tr>}
              {data.staff?.map((s) => (
                <tr key={s.guardId} className="h-10 border-t" data-testid={`ack-${s.name}`}>
                  <td className="px-3 font-medium">{s.name}</td>
                  <td className="px-3">{s.acknowledged ? <Pill tone="green">Up to date</Pill> : <Pill tone="amber">{s.version ? `Has version ${s.version}` : "Not acknowledged"}</Pill>}</td>
                  <td className="num px-3 text-muted-foreground">{s.at ? fmtInTz(s.at, "d MMM HH:mm") : "—"}</td>
                  <td className="num px-3 text-muted-foreground">{s.nextShift ? fmtInTz(s.nextShift, "EEE d MMM HH:mm") : "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {tab === "history" && (
        <div className="space-y-3">
          {data.versions.map((v) => (
            <details key={v.version} className="rounded-lg border bg-card p-4" open={v.version === data.version}>
              <summary className="cursor-pointer text-[13px]"><span className="font-medium">Version {v.version}</span> · {fmtInTz(v.publishedAt, "d MMM yyyy HH:mm")} · {v.publishedBy}{v.changeNote ? ` · ${v.changeNote}` : ""}{!v.requireAck && " · minor correction"}</summary>
              <SafeMarkdown html={v.html} className="mt-3" />
            </details>
          ))}
        </div>
      )}
    </>
  );
}
