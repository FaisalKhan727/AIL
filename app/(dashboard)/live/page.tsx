"use client";
import * as React from "react";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { Phone, RefreshCw } from "lucide-react";
import { PageHeader } from "@/components/shell/page-header";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/fetcher";
import { fmtTime } from "@/lib/date";
import { cn } from "@/lib/utils";
import { Pill, Stat } from "@/components/ops/kit";
import { ErrorState, Skeleton } from "@/components/ui/states";
import dynamic from "next/dynamic";
import type { MapData } from "@/components/live/live-map";
import { SafetyBoard } from "@/components/field-ops/safety-board";

const LiveMap = dynamic(() => import("@/components/live/live-map"), { ssr: false, loading: () => <div className="h-[420px] animate-pulse rounded-lg border bg-muted/40" /> });

interface Issue { kind: "MISSED_CLOCK_IN" | "LATE" | "NO_CLOCK_OUT" | "UNFILLED" | "UNCONFIRMED"; shiftId: string; rosterId?: string; guardId?: string; guardName?: string; phone?: string; siteId: string; siteName: string; start: string; end: string; minutes: number }
interface Live {
  at: string;
  counts: { onDuty: number; rosteredNow: number; late: number; missed: number; noClockOut: number; unfilled: number; unconfirmed: number; sitesShort: number };
  onDuty: { shiftId: string; guardId: string; guardName: string; phone: string; siteName: string; clockIn: string; end: string; role: string | null }[];
  issues: Issue[];
  upcoming: { shiftId: string; guardName: string | null; siteName: string; start: string; status: string }[];
  sites: { siteId: string; siteName: string; rostered: number; present: number }[];
  alerts: { id: string; kind: string; at: string; sentTo: string | null; siteName: string; guardName: string }[];
}
const ALERT_LABEL: Record<string, string> = { NO_CLOCK_IN: "Missed clock-in", LATE: "Late clock-in", NO_CLOCK_OUT: "No clock-out", EARLY_FINISH: "Early finish", OFF_SITE: "Clocked in off site" };

const KIND: Record<Issue["kind"], [string, "red" | "amber" | "grey"]> = {
  MISSED_CLOCK_IN: ["Not clocked in", "red"],
  NO_CLOCK_OUT: ["Not clocked out", "amber"],
  UNFILLED: ["No one assigned", "red"],
  LATE: ["Running late", "amber"],
  UNCONFIRMED: ["Not confirmed", "grey"],
};
const ago = (m: number) => (m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`);

export default function LivePage() {
  const { data, isLoading, isError, refetch, isFetching } = useQuery<Live>({
    queryKey: ["live"],
    queryFn: () => api(`/api/live`),
    refetchInterval: 30_000,
    refetchIntervalInBackground: false,
  });
  const map = useQuery<MapData>({ queryKey: ["live-map"], queryFn: () => api(`/api/live/map`), refetchInterval: 30_000, refetchIntervalInBackground: false });

  return (
    <>
      <PageHeader
        title="Live operations"
        description={data ? `Attendance against the roster, updated ${fmtTime(data.at)}. Refreshes every 30 seconds.` : "Attendance against the roster."}
        actions={<Button variant="outline" onClick={() => refetch()} disabled={isFetching}><RefreshCw className={cn(isFetching && "animate-spin")} /> Refresh</Button>}
      />
      {isError ? <ErrorState onRetry={() => refetch()} /> : isLoading || !data ? <Skeleton rows={6} /> : (
        <>
          <div className="mb-5 grid grid-cols-2 gap-px overflow-hidden rounded-lg border bg-border md:grid-cols-3 xl:grid-cols-6">
            <Stat label="On duty now" value={`${data.counts.onDuty}`} sub={`${data.counts.rosteredNow} rostered right now`} />
            <Stat label="Not clocked in" value={data.counts.missed} tone={data.counts.missed ? "text-destructive" : undefined} sub={`${data.counts.late} more running late`} />
            <Stat label="No one assigned" value={data.counts.unfilled} tone={data.counts.unfilled ? "text-destructive" : undefined} sub="Next 12 hours" />
            <Stat label="Not clocked out" value={data.counts.noClockOut} tone={data.counts.noClockOut ? "text-warning" : undefined} sub="15+ min past finish" />
            <Stat label="Not confirmed" value={data.counts.unconfirmed} sub="Starting in 12 hours" />
            <Stat label="Locations short" value={data.counts.sitesShort} tone={data.counts.sitesShort ? "text-warning" : undefined} sub={`of ${data.sites.length} staffed now`} />
          </div>

          {/* Field operations: panic alerts and welfare checks (security module). */}
          <SafetyBoard compact />

          <section className="mb-6">
            <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
              <h2 className="text-section">Map</h2>
              {map.data && map.data.unlocated > 0 && <Link href="/sites" className="text-[12px] text-muted-foreground hover:text-foreground">{map.data.unlocated} location{map.data.unlocated === 1 ? " has" : "s have"} no coordinates. Add them in Locations.</Link>}
            </div>
            {map.data ? (map.data.sites.length || map.data.staff.length ? <LiveMap data={map.data} /> : (
              <p className="rounded-lg border bg-card px-4 py-6 text-center text-[13px] text-muted-foreground">Add coordinates to your locations (Locations, Edit, Clock-in location) to see them on the map.</p>
            )) : <div className="h-[420px] animate-pulse rounded-lg border bg-muted/40" />}
          </section>

          <section className="mb-6">
            <h2 className="text-section mb-2">Needs attention</h2>
            {data.issues.length === 0 ? (
              <p className="rounded-lg border bg-card px-4 py-6 text-center text-[13px] text-muted-foreground">Everyone rostered now has clocked in, and every shift in the next 12 hours has someone assigned.</p>
            ) : (
              <div className="divide-y rounded-lg border bg-card">
                {data.issues.map((i) => (
                  <div key={`${i.kind}-${i.shiftId}`} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-2.5 text-[13px]">
                    <Pill tone={KIND[i.kind][1]} className="w-32 justify-center">{KIND[i.kind][0]}</Pill>
                    <div className="min-w-[12rem] flex-1">
                      <span className="font-medium">{i.guardName || "Open shift"}</span>
                      <span className="text-muted-foreground"> · {i.siteName} · {fmtTime(i.start)}–{fmtTime(i.end)}</span>
                    </div>
                    <div className="num text-[12px] text-muted-foreground">
                      {i.kind === "UNFILLED" || i.kind === "UNCONFIRMED" ? (i.minutes > 0 ? `starts in ${ago(i.minutes)}` : `started ${ago(-i.minutes)} ago`) : i.kind === "NO_CLOCK_OUT" ? `finished ${ago(i.minutes)} ago` : `${ago(i.minutes)} after start`}
                    </div>
                    <div className="flex gap-1">
                      {i.phone && <Button size="sm" variant="outline" asChild><a href={`tel:${i.phone}`}><Phone /> Call</a></Button>}
                      {i.rosterId && <Button size="sm" variant="outline" asChild><Link href={`/rosters/${i.rosterId}`}>{i.kind === "UNFILLED" ? "Assign" : "Open roster"}</Link></Button>}
                      {(i.kind === "MISSED_CLOCK_IN" || i.kind === "NO_CLOCK_OUT") && <Button size="sm" variant="ghost" asChild><Link href="/timesheets">Timesheet</Link></Button>}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>

          <div className="grid gap-6 xl:grid-cols-[1fr_22rem]">
            <section>
              <h2 className="text-section mb-2">On duty</h2>
              <div className="overflow-x-auto rounded-lg border bg-card">
                <table className="w-full text-[13px]">
                  <thead className="bg-muted/50 text-left text-[12px] text-muted-foreground"><tr><th className="h-9 px-3 font-medium">Employee</th><th className="px-3 font-medium">Location</th><th className="px-3 font-medium">Clocked in</th><th className="px-3 font-medium">Finishes</th><th /></tr></thead>
                  <tbody>
                    {data.onDuty.length === 0 && <tr><td colSpan={5} className="px-3 py-6 text-center text-muted-foreground">Nobody is clocked in right now.</td></tr>}
                    {data.onDuty.map((o) => (
                      <tr key={o.shiftId} className="h-11 border-t">
                        <td className="px-3"><Link href={`/guards/${o.guardId}`} className="font-medium hover:underline">{o.guardName}</Link>{o.role && <span className="text-muted-foreground"> · {o.role}</span>}</td>
                        <td className="px-3">{o.siteName}</td>
                        <td className="num px-3">{fmtTime(o.clockIn)}</td>
                        <td className="num px-3">{fmtTime(o.end)}</td>
                        <td className="px-3 text-right"><a href={`tel:${o.phone}`} className="text-muted-foreground hover:text-foreground" aria-label={`Call ${o.guardName}`} title="Call"><Phone className="inline h-4 w-4" strokeWidth={1.75} /></a></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
            <div className="space-y-6">
              <section>
                <h2 className="text-section mb-2">Location coverage</h2>
                <div className="divide-y rounded-lg border bg-card">
                  {data.sites.length === 0 && <p className="px-4 py-6 text-center text-[13px] text-muted-foreground">No shifts in progress.</p>}
                  {data.sites.map((s) => (
                    <div key={s.siteId} className="flex items-center gap-3 px-4 py-2.5 text-[13px]">
                      <span className={cn("dot", s.present >= s.rostered ? "text-success" : s.present ? "text-warning" : "text-destructive")} />
                      <Link href={`/sites/${s.siteId}`} className="flex-1 truncate hover:underline">{s.siteName}</Link>
                      <span className="num">{s.present}/{s.rostered}</span>
                    </div>
                  ))}
                </div>
              </section>
              <section>
                <h2 className="text-section mb-2">Attendance alerts sent</h2>
                <div className="divide-y rounded-lg border bg-card">
                  {data.alerts.length === 0 && <p className="px-4 py-6 text-center text-[13px] text-muted-foreground">None in the last 12 hours.</p>}
                  {data.alerts.map((a) => (
                    <div key={a.id} className="px-4 py-2.5 text-[13px]">
                      <div className="flex items-center gap-3">
                        <span className="num w-11 text-muted-foreground">{fmtTime(a.at)}</span>
                        <span className="flex-1 truncate">{ALERT_LABEL[a.kind] ?? a.kind}<span className="text-muted-foreground"> · {a.guardName} · {a.siteName}</span></span>
                      </div>
                      {a.sentTo && <div className="ml-14 text-[12px] text-muted-foreground">Texted: {a.sentTo}</div>}
                    </div>
                  ))}
                </div>
              </section>
              <section>
                <h2 className="text-section mb-2">Starting in the next 4 hours</h2>
                <div className="divide-y rounded-lg border bg-card">
                  {data.upcoming.length === 0 && <p className="px-4 py-6 text-center text-[13px] text-muted-foreground">No shifts start in the next 4 hours.</p>}
                  {data.upcoming.map((u) => (
                    <div key={u.shiftId} className="flex items-center gap-3 px-4 py-2.5 text-[13px]">
                      <span className="num w-11 text-muted-foreground">{fmtTime(u.start)}</span>
                      <span className="flex-1 truncate">{u.guardName ?? <span className="text-destructive">Unassigned</span>}<span className="text-muted-foreground"> · {u.siteName}</span></span>
                      {u.status === "PENDING" && <Pill tone="grey">Unconfirmed</Pill>}
                    </div>
                  ))}
                </div>
              </section>
            </div>
          </div>
        </>
      )}
    </>
  );
}
