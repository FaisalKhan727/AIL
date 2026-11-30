"use client";
import * as React from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronDown, ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { ErrorState, Skeleton } from "@/components/ui/states";
import { api } from "@/lib/fetcher";
import { money } from "@/lib/ops";
import { StatusPill, Tabs, useAct } from "@/components/ops/kit";
import { Empty, PortalHeading, useFormat } from "@/components/client-portal/shell";

interface Inc {
  id: string; ref: number; site: string; type: string; severity: string; status: string; zone: string | null; narrative: string; persons: string | null; lossValue: number | null;
  occurredAt: string; alarmRef: number | null; hasPhoto: boolean; canComment: boolean; updates: { id: string; at: string; actor: string; text: string }[];
}
const OPEN = new Set(["OPEN", "UNDER_REVIEW", "ESCALATED"]);

export default function ClientIncidents() {
  const f = useFormat();
  const [tab, setTab] = React.useState<"open" | "all">("open");
  const [openId, setOpenId] = React.useState<string | null>(null);
  const { data, isLoading, isError, refetch } = useQuery<{ incidents: Inc[] }>({ queryKey: ["client-incidents"], queryFn: () => api(`/api/client/incidents`) });
  const all = data?.incidents ?? [];
  const rows = tab === "open" ? all.filter((i) => OPEN.has(i.status)) : all;
  return (
    <>
      <PortalHeading title="Incidents" description="Incidents our guards reported at your locations, and what's been done about each. Add a comment if you have more information." />
      <Tabs value={tab} onChange={setTab} tabs={[{ key: "open", label: "Open", count: all.filter((i) => OPEN.has(i.status)).length }, { key: "all", label: "All", count: all.length }]} />
      {isError ? <ErrorState onRetry={() => refetch()} /> : isLoading || !data ? <Skeleton rows={6} /> : rows.length === 0 ? <Empty>{tab === "open" ? "No open incidents at your locations." : "No incidents reported at your locations."}</Empty> : (
        <div className="divide-y rounded-lg border bg-card">
          {rows.map((i) => {
            const open = openId === i.id;
            return (
              <div key={i.id} data-testid="incident-row">
                <button className="flex w-full flex-wrap items-center gap-x-4 gap-y-1 px-4 py-3 text-left text-[13px] hover:bg-muted/40" aria-expanded={open} onClick={() => setOpenId(open ? null : i.id)}>
                  {open ? <ChevronDown className="h-4 w-4 text-muted-foreground" /> : <ChevronRight className="h-4 w-4 text-muted-foreground" />}
                  <div className="w-36"><div className="font-medium">{f.dateTime(i.occurredAt)}</div><div className="num text-muted-foreground">INC-{i.ref}</div></div>
                  <div className="min-w-0 flex-1 max-sm:basis-full"><div className="font-medium">{i.type}</div><div className="truncate text-muted-foreground">{i.site}{i.zone ? ` · ${i.zone}` : ""}</div></div>
                  <StatusPill status={i.severity} />
                  <StatusPill status={i.status} />
                </button>
                {open && <IncidentDetail i={i} />}
              </div>
            );
          })}
        </div>
      )}
    </>
  );
}

function IncidentDetail({ i }: { i: Inc }) {
  const f = useFormat();
  const act = useAct();
  const qc = useQueryClient();
  const [text, setText] = React.useState("");
  return (
    <div className="space-y-3 border-t bg-muted/20 px-4 py-3 text-[13px] sm:pl-12">
      <p className="whitespace-pre-wrap">{i.narrative}</p>
      {(i.persons || i.lossValue !== null || i.alarmRef !== null) && (
        <dl className="grid gap-x-6 gap-y-1 sm:grid-cols-3">
          {i.persons && <div><dt className="text-[12px] text-muted-foreground">Persons involved</dt><dd>{i.persons}</dd></div>}
          {i.lossValue !== null && <div><dt className="text-[12px] text-muted-foreground">Estimated loss</dt><dd className="num">{money(i.lossValue)}</dd></div>}
          {i.alarmRef !== null && <div><dt className="text-[12px] text-muted-foreground">From alarm</dt><dd className="num">ALM-{i.alarmRef}</dd></div>}
        </dl>
      )}
      {i.hasPhoto && (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={`/api/client/incidents/${i.id}/photo`} alt={`Photo for INC-${i.ref}`} className="max-h-72 rounded-md border" />
      )}
      <div>
        <h3 className="mb-1 text-[12px] font-medium text-muted-foreground">Updates</h3>
        {i.updates.length === 0 ? <p className="text-muted-foreground">No updates yet.</p> : (
          <ol className="space-y-1.5">
            {i.updates.map((u) => <li key={u.id}><span className="num text-muted-foreground">{f.dateTime(u.at)}</span> · <span className="font-medium">{u.actor}</span>: {u.text}</li>)}
          </ol>
        )}
      </div>
      {i.canComment && (
        <form className="space-y-2" onSubmit={async (e) => {
          e.preventDefault();
          if (await act(() => api(`/api/client/incidents/${i.id}/comments`, { method: "POST", body: JSON.stringify({ text }) }), "Comment added")) {
            setText("");
            qc.invalidateQueries({ queryKey: ["client-incidents"] });
          }
        }}>
          <Textarea aria-label="Add a comment" placeholder="Add a comment for our team" rows={2} value={text} onChange={(e) => setText(e.target.value)} maxLength={2000} />
          <Button type="submit" size="sm" disabled={!text.trim()}>Add comment</Button>
        </form>
      )}
    </div>
  );
}
