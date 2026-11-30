"use client";
import * as React from "react";
import Papa from "papaparse";
import { useQuery } from "@tanstack/react-query";
import { Download } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ErrorState, Skeleton } from "@/components/ui/states";
import { api } from "@/lib/fetcher";
import { cn } from "@/lib/utils";
import { Panel, Pill, Stat } from "@/components/ops/kit";
import { DateRange, Empty, PortalHeading, StatGrid, hrs, localDay, useFormat } from "@/components/client-portal/shell";

interface Row { id: string; siteId: string; siteName: string; role: string | null; guard: string | null; scheduledStart: string; scheduledEnd: string; actualStart: string | null; actualEnd: string | null; source: "TIMESHEET" | "CLOCK" | "NONE"; breakMins: number; rostered: number; delivered: number; noShow: boolean }
interface Att { from: string; to: string; rows: Row[]; bySite: { siteId: string; siteName: string; shifts: number; rostered: number; delivered: number; variance: number; pct: number | null }[]; totals: { shifts: number; rostered: number; delivered: number; pct: number | null } }

export default function ClientAttendance() {
  const f = useFormat();
  const [range, setRange] = React.useState<{ from: string; to: string } | null>(null);
  const from = range?.from ?? localDay(f.timeZone, -13);
  const to = range?.to ?? localDay(f.timeZone);
  const { data, isLoading, isError, refetch } = useQuery<Att>({ queryKey: ["client-attendance", from, to], queryFn: () => api(`/api/client/attendance?from=${from}&to=${to}`) });

  const download = () => {
    if (!data) return;
    const csv = Papa.unparse(data.rows.map((r) => ({
      Date: f.date(r.scheduledStart), Location: r.siteName, Role: r.role ?? "", Guard: r.guard ?? "",
      "Scheduled start": f.time(r.scheduledStart), "Scheduled end": f.time(r.scheduledEnd),
      "Actual start": r.actualStart ? f.time(r.actualStart) : "", "Actual end": r.actualEnd ? f.time(r.actualEnd) : "",
      "Actual from": r.source === "TIMESHEET" ? "Approved timesheet" : r.source === "CLOCK" ? "Clock-in" : "No record",
      "Break (min)": r.breakMins, "Hours rostered": r.rostered, "Hours delivered": r.delivered,
    })));
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv" }));
    a.download = `attendance-${data.from}-to-${data.to}.csv`;
    a.click();
  };

  return (
    <>
      <PortalHeading
        title="Attendance"
        description="Completed shifts at your locations: when each was scheduled, when the guard actually started and finished, and hours delivered against hours rostered. Actual times come from approved timesheets where we have them, otherwise from the guard's clock-in."
        action={<div className="flex flex-wrap items-end gap-2"><DateRange from={from} to={to} onChange={(a, b) => setRange({ from: a, to: b })} /><Button variant="outline" onClick={download} disabled={!data?.rows.length}><Download /> CSV</Button></div>}
      />
      {isError ? <ErrorState onRetry={() => refetch()} /> : isLoading || !data ? <Skeleton rows={8} /> : (
        <>
          <StatGrid>
            <Stat label="Shifts completed" value={<span className="num">{data.totals.shifts}</span>} />
            <Stat label="Hours rostered" value={<span className="num">{hrs(data.totals.rostered)}</span>} />
            <Stat label="Hours delivered" value={<span className="num" data-testid="att-delivered">{hrs(data.totals.delivered)}</span>} />
            <Stat label="Delivered" value={<span className="num">{data.totals.pct === null ? "—" : `${data.totals.pct}%`}</span>} sub="of rostered hours" tone={data.totals.pct !== null && data.totals.pct < 95 ? "text-warning" : undefined} />
          </StatGrid>
          {data.rows.length === 0 ? <Empty>No completed shifts at your locations in this period.</Empty> : (
            <div className="space-y-4">
              <Panel title="By location">
                <div className="-mx-4 overflow-x-auto px-4">
                  <table className="w-full min-w-[480px] text-[13px]">
                    <thead className="text-left text-[12px] text-muted-foreground"><tr><th className="h-8 font-medium">Location</th><th className="text-right font-medium">Shifts</th><th className="text-right font-medium">Rostered</th><th className="text-right font-medium">Delivered</th><th className="text-right font-medium">Difference</th></tr></thead>
                    <tbody>
                      {data.bySite.map((s) => (
                        <tr key={s.siteId} className="h-9 border-t">
                          <td className="font-medium">{s.siteName}</td>
                          <td className="num text-right">{s.shifts}</td>
                          <td className="num text-right">{s.rostered.toFixed(2)}</td>
                          <td className="num text-right">{s.delivered.toFixed(2)}</td>
                          <td className={cn("num text-right", s.variance < 0 && "text-warning")}>{s.variance > 0 ? "+" : ""}{s.variance.toFixed(2)}{s.pct !== null ? <span className="text-muted-foreground"> · {s.pct}%</span> : null}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </Panel>
              <div className="overflow-x-auto rounded-lg border bg-card">
                <table className="w-full min-w-[760px] text-[13px]">
                  <thead className="bg-muted/50 text-left text-[12px] text-muted-foreground"><tr><th className="h-9 px-3 font-medium">Date</th><th className="px-3 font-medium">Location</th><th className="px-3 font-medium">Guard</th><th className="px-3 font-medium">Scheduled</th><th className="px-3 font-medium">Actual</th><th className="px-3 text-right font-medium">Rostered</th><th className="px-3 text-right font-medium">Delivered</th></tr></thead>
                  <tbody>
                    {data.rows.map((r) => (
                      <tr key={r.id} className="h-11 border-t" data-testid="att-row">
                        <td className="px-3">{f.day(r.scheduledStart)}</td>
                        <td className="px-3 font-medium">{r.siteName}</td>
                        <td className="px-3">{r.guard ?? <span className="text-muted-foreground">Unfilled</span>}</td>
                        <td className="num px-3 text-muted-foreground">{f.time(r.scheduledStart)}–{f.time(r.scheduledEnd)}</td>
                        <td className="num px-3">{r.source === "NONE" ? <Pill tone="red">No attendance</Pill> : <>{f.time(r.actualStart)}–{r.actualEnd ? f.time(r.actualEnd) : "—"}{r.source === "CLOCK" && <span className="ml-1 text-[12px] text-muted-foreground">clocked</span>}</>}</td>
                        <td className="num px-3 text-right">{r.rostered.toFixed(2)}</td>
                        <td className={cn("num px-3 text-right", r.delivered < r.rostered && "text-warning")}>{r.delivered.toFixed(2)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </>
      )}
    </>
  );
}
