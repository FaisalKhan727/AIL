"use client";
import { useQuery } from "@tanstack/react-query";
import { ErrorState, Skeleton } from "@/components/ui/states";
import { api } from "@/lib/fetcher";
import { Panel, Pill, Stat } from "@/components/ops/kit";
import { LicenceBadge } from "@/components/client-portal/badges";
import type { GuardLicenceBadge } from "@/lib/client-timesheets";
import { Empty, PortalHeading, StatGrid, useFormat } from "@/components/client-portal/shell";

interface Loc {
  id: string; name: string; onDuty: number; rosteredNow: number; laterToday: number; week: number[];
  guards: { shiftId: string; label: string; clockInAt: string; until: string; licence: GuardLicenceBadge }[];
}
interface Resp { at: string; days: string[]; showNames: boolean; locations: Loc[]; totals: { onDuty: number; rosteredNow: number; laterToday: number } }


export default function ClientGuards() {
  const f = useFormat();
  const { data, isLoading, isError, refetch } = useQuery<Resp>({ queryKey: ["client-guards"], queryFn: () => api(`/api/client/guards`), refetchInterval: 60_000 });
  if (isError) return <ErrorState onRetry={() => refetch()} />;
  if (isLoading || !data) return <Skeleton rows={8} />;
  const t = data.totals;
  return (
    <>
      <PortalHeading title="Guards on site" description={`How many guards are at each of your locations, as of ${f.time(data.at)}. On duty means the guard has clocked in at the location.`} />
      <StatGrid>
        <Stat label="On duty now" value={<span className="num" data-testid="guards-on-duty">{t.onDuty}</span>} sub="clocked in" tone={t.onDuty < t.rosteredNow ? "text-warning" : undefined} />
        <Stat label="Rostered now" value={<span className="num" data-testid="guards-rostered-now">{t.rosteredNow}</span>} />
        <Stat label="Starting later today" value={<span className="num">{t.laterToday}</span>} />
        <Stat label="Locations" value={<span className="num">{data.locations.length}</span>} />
      </StatGrid>

      {data.locations.length === 0 ? <Empty>No locations are linked to your account yet.</Empty> : (
        <div className="space-y-4">
          {data.locations.map((l) => (
            <Panel key={l.id} title={l.name}>
              <div className="space-y-3" data-testid="guards-site">
                <div className="flex flex-wrap gap-x-6 gap-y-1 text-[13px]">
                  <span><span className="num font-semibold" data-testid="site-on-duty">{l.onDuty}</span> <span className="text-muted-foreground">on duty</span></span>
                  <span><span className="num font-semibold">{l.rosteredNow}</span> <span className="text-muted-foreground">rostered now</span></span>
                  <span><span className="num font-semibold">{l.laterToday}</span> <span className="text-muted-foreground">later today</span></span>
                  {l.rosteredNow > 0 && (l.onDuty >= l.rosteredNow ? <Pill tone="green">Covered</Pill> : <Pill tone="amber">{l.rosteredNow - l.onDuty} not yet on duty</Pill>)}
                </div>
                {l.guards.length > 0 ? (
                  <ul className="divide-y rounded-md border text-[13px]">
                    {l.guards.map((g) => (
                      <li key={g.shiftId} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-3 py-2" data-testid="guard-on-duty">
                        <span className="min-w-0 flex-1 font-medium">{g.label}</span>
                        <span className="num text-muted-foreground">On since {f.time(g.clockInAt)}, until {f.time(g.until)}</span>
                        <LicenceBadge badge={g.licence} />
                      </li>
                    ))}
                  </ul>
                ) : <p className="text-[13px] text-muted-foreground">Nobody is on duty here right now.</p>}
                <div className="-mx-4 overflow-x-auto px-4">
                  <table className="w-full min-w-[420px] text-[13px]">
                    <thead className="text-left text-[12px] text-muted-foreground"><tr><th className="h-8 pr-2 font-medium">Guards rostered</th>{data.days.map((d) => <th key={d} className="px-1 text-right font-medium">{new Date(`${d}T12:00:00Z`).toLocaleDateString("en-AU", { weekday: "short", timeZone: "UTC" })} {Number(d.slice(8))}</th>)}</tr></thead>
                    <tbody><tr className="h-8 border-t"><td className="pr-2 text-muted-foreground">Next 7 days</td>{l.week.map((n, i) => <td key={i} className={`num px-1 text-right ${n ? "font-medium" : "text-muted-foreground"}`}>{n || "–"}</td>)}</tr></tbody>
                  </table>
                </div>
              </div>
            </Panel>
          ))}
        </div>
      )}
      {!data.showNames && <p className="mt-3 text-[12px] text-muted-foreground">Guards are numbered rather than named on this page. Ask us if you need to know who is on site.</p>}
    </>
  );
}
