"use client";
import * as React from "react";
import { useQuery } from "@tanstack/react-query";
import { ErrorState, Skeleton } from "@/components/ui/states";
import { api } from "@/lib/fetcher";
import { cn } from "@/lib/utils";
import { Panel, Pill, Stat, StatusPill } from "@/components/ops/kit";
import { DateRange, Empty, PortalHeading, StatGrid, localDay, useFormat } from "@/components/client-portal/shell";

interface Data {
  from: string; to: string;
  sla: { patrolPct: number; alarmMins: number };
  jobs: { id: string; date: string; run: string; status: string; scanned: number; total: number; pct: number; startedAt: string | null; completedAt: string | null }[];
  alarms: { id: string; ref: number; site: string; zone: string | null; type: string; priority: string; status: string; triggeredAt: string; onSceneAt: string | null; outcome: string | null; responseMins: number | null; sla: string; targetMins: number; withinClientSla: boolean | null }[];
  totals: { jobs: number; completedPct: number | null; checkpointsPct: number | null; alarms: number; avgResponseMins: number | null; withinSlaPct: number | null };
}

export default function ClientPatrols() {
  const f = useFormat();
  const [range, setRange] = React.useState<{ from: string; to: string } | null>(null);
  const from = range?.from ?? localDay(f.timeZone, -29);
  const to = range?.to ?? localDay(f.timeZone);
  const { data, isLoading, isError, refetch } = useQuery<Data>({ queryKey: ["client-patrols", from, to], queryFn: () => api(`/api/client/patrols?from=${from}&to=${to}`) });
  return (
    <>
      <PortalHeading
        title="Patrols and alarms"
        description="Mobile patrols completed on your runs with the checkpoints scanned, and how quickly we responded to alarms at your locations."
        action={<DateRange from={from} to={to} onChange={(a, b) => setRange({ from: a, to: b })} />}
      />
      {isError ? <ErrorState onRetry={() => refetch()} /> : isLoading || !data ? <Skeleton rows={8} /> : (
        <>
          <StatGrid>
            <Stat label="Patrols" value={<span className="num">{data.totals.jobs}</span>} sub={data.totals.completedPct === null ? "none in this period" : `${data.totals.completedPct}% fully completed`} />
            <Stat label="Checkpoints scanned" value={<span className="num">{data.totals.checkpointsPct === null ? "—" : `${data.totals.checkpointsPct}%`}</span>} sub={`target ${data.sla.patrolPct}%`} tone={data.totals.checkpointsPct !== null && data.totals.checkpointsPct < data.sla.patrolPct ? "text-warning" : undefined} />
            <Stat label="Alarms" value={<span className="num">{data.totals.alarms}</span>} />
            <Stat label="Average response" value={<span className="num">{data.totals.avgResponseMins === null ? "—" : `${data.totals.avgResponseMins} min`}</span>} sub={data.totals.withinSlaPct === null ? `target ${data.sla.alarmMins} min` : `${data.totals.withinSlaPct}% within ${data.sla.alarmMins} min`} />
          </StatGrid>
          <div className="space-y-4">
            <Panel title="Patrols">
              {data.jobs.length === 0 ? <Empty>No completed patrols on your runs in this period.</Empty> : (
                <ul className="-my-2 divide-y">
                  {data.jobs.map((j) => (
                    <li key={j.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 py-2.5 text-[13px]" data-testid="patrol-row">
                      <div className="w-28 font-medium">{f.ymd(j.date)}</div>
                      <div className="min-w-0 flex-1 max-sm:basis-full"><div className="font-medium">{j.run}</div><div className="num text-muted-foreground">{j.startedAt ? f.time(j.startedAt) : "—"}–{j.completedAt ? f.time(j.completedAt) : "—"}</div></div>
                      <div className="num w-40"><span className="font-semibold">{j.scanned}</span> of {j.total} checkpoints</div>
                      <StatusPill status={j.status} />
                    </li>
                  ))}
                </ul>
              )}
            </Panel>
            <Panel title="Alarm responses">
              {data.alarms.length === 0 ? <Empty>No alarms at your locations in this period.</Empty> : (
                <ul className="-my-2 divide-y">
                  {data.alarms.map((a) => (
                    <li key={a.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 py-2.5 text-[13px]" data-testid="alarm-row">
                      <div className="w-36"><div className="font-medium">{f.dateTime(a.triggeredAt)}</div><div className="num text-muted-foreground">ALM-{a.ref}</div></div>
                      <div className="min-w-0 flex-1 max-sm:basis-full"><div className="font-medium">{a.type}</div><div className="truncate text-muted-foreground">{a.site}{a.zone ? ` · ${a.zone}` : ""}{a.outcome ? ` · ${a.outcome}` : ""}</div></div>
                      <div className={cn("num w-40", a.withinClientSla === false && "text-warning")}>
                        {a.responseMins === null ? <span className="text-muted-foreground">No guard on scene yet</span> : <>On scene in {a.responseMins} min</>}
                      </div>
                      {a.withinClientSla === null ? null : a.withinClientSla ? <Pill tone="green">Within target</Pill> : <Pill tone="amber">Over target</Pill>}
                      <StatusPill status={a.status} />
                    </li>
                  ))}
                </ul>
              )}
            </Panel>
          </div>
        </>
      )}
    </>
  );
}
