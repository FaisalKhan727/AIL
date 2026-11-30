"use client";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { ErrorState, Skeleton } from "@/components/ui/states";
import { api } from "@/lib/fetcher";
import { Panel, Pill, Stat, StatusPill } from "@/components/ops/kit";
import { Empty, PortalHeading, StatGrid, hrs, useFormat } from "@/components/client-portal/shell";

interface Overview {
  at: string;
  days: string[];
  locations: { id: string; name: string; address: string; rosteredToday: number; rosteredNow: number; onDuty: number; unfilledNow: number; week: number[]; weekHours: number }[];
  totals: { locations: number; onDuty: number; rosteredNow: number; weekHours: number; openIncidents: number; openRequests: number };
  alarms: { id: string; ref: number; site: string; type: string; priority: string; status: string; triggeredAt: string; responseMins: number | null; sla: string; targetMins: number }[];
}

export default function ClientOverview() {
  const f = useFormat();
  const { data, isLoading, isError, refetch } = useQuery<Overview>({ queryKey: ["client-overview"], queryFn: () => api(`/api/client/overview`), refetchInterval: 60_000 });
  if (isError) return <ErrorState onRetry={() => refetch()} />;
  if (isLoading || !data) return <Skeleton rows={8} />;
  const t = data.totals;
  return (
    <>
      <PortalHeading title="Overview" description={`Coverage at your locations right now, as of ${f.time(data.at)}.`} />
      <StatGrid>
        <Stat label="On duty now" value={<span className="num">{t.onDuty}</span>} sub={`${t.rosteredNow} rostered right now`} tone={t.onDuty < t.rosteredNow ? "text-warning" : undefined} />
        <Stat label="Rostered next 7 days" value={<span className="num">{hrs(t.weekHours)}</span>} sub={`across ${t.locations} location${t.locations === 1 ? "" : "s"}`} />
        <Stat label="Open incidents" value={<Link href="/client/incidents" className="num hover:underline">{t.openIncidents}</Link>} sub="reported at your locations" tone={t.openIncidents ? "text-destructive" : undefined} />
        <Stat label="Open requests" value={<Link href="/client/requests" className="num hover:underline">{t.openRequests}</Link>} sub="waiting on us" />
      </StatGrid>

      <div className="space-y-4">
        <Panel title="Today at your locations">
          {data.locations.length === 0 ? <p className="text-[13px] text-muted-foreground">No locations are linked to your account yet.</p> : (
            <ul className="-my-2 divide-y">
              {data.locations.map((l) => {
                const pill = l.rosteredNow === 0 ? <Pill tone="grey">No shift now</Pill> : l.onDuty >= l.rosteredNow ? <Pill tone="green">Covered</Pill> : <Pill tone="amber">{l.rosteredNow - l.onDuty} not yet on duty</Pill>;
                return (
                  <li key={l.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 py-2.5 text-[13px]" data-testid="coverage-row">
                    <div className="min-w-0 flex-1 max-sm:basis-full"><div className="font-medium">{l.name}</div><div className="truncate text-muted-foreground">{l.address}</div></div>
                    <div className="num w-40 text-muted-foreground"><span className="font-semibold text-foreground">{l.onDuty}</span> on duty of {l.rosteredNow} now</div>
                    <div className="num w-28 text-muted-foreground">{l.rosteredToday} shift{l.rosteredToday === 1 ? "" : "s"} today</div>
                    <div className="w-36">{pill}</div>
                  </li>
                );
              })}
            </ul>
          )}
        </Panel>

        <Panel title="Rostered hours, next 7 days">
          {data.locations.length === 0 ? <p className="text-[13px] text-muted-foreground">Nothing rostered.</p> : (
            <div className="-mx-4 overflow-x-auto px-4">
              <table className="w-full min-w-[560px] text-[13px]">
                <thead className="text-left text-[12px] text-muted-foreground">
                  <tr><th className="h-8 pr-3 font-medium">Location</th>{data.days.map((d) => <th key={d} className="px-2 text-right font-medium">{new Date(`${d}T12:00:00Z`).toLocaleDateString("en-AU", { weekday: "short", timeZone: "UTC" })} {Number(d.slice(8))}</th>)}<th className="pl-2 text-right font-medium">Total</th></tr>
                </thead>
                <tbody>
                  {data.locations.map((l) => (
                    <tr key={l.id} className="h-9 border-t">
                      <td className="pr-3 font-medium">{l.name}</td>
                      {l.week.map((h, i) => <td key={i} className={`num px-2 text-right ${h ? "" : "text-muted-foreground"}`}>{h ? h.toFixed(1) : "–"}</td>)}
                      <td className="num pl-2 text-right font-semibold">{l.weekHours.toFixed(1)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Panel>

        <Panel title="Recent alarms" action={<Link href="/client/patrols" className="text-[12px] text-primary hover:underline">All alarms</Link>}>
          {data.alarms.length === 0 ? <Empty>No alarms at your locations.</Empty> : (
            <ul className="-my-2 divide-y">
              {data.alarms.map((a) => (
                <li key={a.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 py-2.5 text-[13px]">
                  <div className="w-36"><div className="font-medium">{f.dateTime(a.triggeredAt)}</div><div className="num text-muted-foreground">ALM-{a.ref}</div></div>
                  <div className="min-w-0 flex-1 max-sm:basis-full"><div className="font-medium">{a.type}</div><div className="truncate text-muted-foreground">{a.site}</div></div>
                  <div className="num w-36 text-muted-foreground">{a.responseMins === null ? "Awaiting response" : `On scene in ${a.responseMins} min`}</div>
                  <StatusPill status={a.status} />
                </li>
              ))}
            </ul>
          )}
        </Panel>
      </div>
    </>
  );
}
