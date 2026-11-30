"use client";
import * as React from "react";
import { useQuery } from "@tanstack/react-query";
import { Download } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { Skeleton, ErrorState } from "@/components/ui/states";
import { Stat } from "@/components/ops/kit";
import { api } from "@/lib/fetcher";
import { downloadCsv } from "@/lib/csv-client";
import { todayLocal } from "@/lib/date";
import type { PatrolReport as Figures } from "@/lib/patrol/report";

interface ClientRow extends Figures { clientId: string | null; clientName: string; slaPct: number | null; runs: (Figures & { runId: string; code: string; name: string })[] }
interface Resp { from: string; to: string; totals: Figures; clients: ClientRow[] }

const daysAgo = (n: number) => todayLocal(new Date(Date.now() - n * 86_400_000));
const pctText = (v: number | null) => (v === null ? "—" : `${v}%`);

/** Patrol performance per client for a period. */
export function PatrolReportView() {
  const [from, setFrom] = React.useState(daysAgo(30));
  const [to, setTo] = React.useState(todayLocal());
  const [clientId, setClientId] = React.useState("");
  const clients = useQuery<{ id: string; name: string }[]>({ queryKey: ["clients"], queryFn: () => api("/api/clients") });
  const q = useQuery<Resp>({ queryKey: ["patrol-report", from, to, clientId], queryFn: () => api(`/api/patrol-reports?from=${from}&to=${to}${clientId ? `&clientId=${clientId}` : ""}`) });

  function exportCsv() {
    if (!q.data) return;
    downloadCsv(`patrol-report-${from}-${to}.csv`, q.data.clients.flatMap((c) => c.runs.map((r) => ({
      Client: c.clientName, Patrol: `${r.code} ${r.name}`, Tours: r.jobs, Completed: r.completed, Checkpoints: r.checkpoints, Scanned: r.scanned, Missed: r.missed,
      "Completion %": r.completionPct ?? "", "Late tours": r.lateTours, Flagged: r.flagged, "Avg minutes between checkpoints": r.avgGapMins ?? "",
    }))));
  }

  return (
    <div className="space-y-4" data-testid="patrol-report">
      <div className="flex flex-wrap items-end gap-3">
        <div className="space-y-1"><Label htmlFor="rf">From</Label><Input id="rf" type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></div>
        <div className="space-y-1"><Label htmlFor="rt">To</Label><Input id="rt" type="date" value={to} onChange={(e) => setTo(e.target.value)} /></div>
        <div className="space-y-1">
          <Label htmlFor="rc">Client</Label>
          <Select id="rc" value={clientId} onChange={(e) => setClientId(e.target.value)}>
            <option value="">All clients</option>
            {(clients.data ?? []).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </Select>
        </div>
        <Button variant="outline" onClick={exportCsv} disabled={!q.data?.clients.length}><Download className="h-4 w-4" /> Export</Button>
      </div>
      {q.isLoading ? <Skeleton rows={4} /> : q.isError || !q.data ? <ErrorState onRetry={() => q.refetch()} /> : (
        <>
          <div className="grid grid-cols-2 gap-px overflow-hidden rounded-lg border bg-border lg:grid-cols-5">
            <Stat label="Tours" value={<span className="num">{q.data.totals.jobs}</span>} sub={`${q.data.totals.completed} fully completed`} />
            <Stat label="Checkpoint completion" value={<span className="num">{pctText(q.data.totals.completionPct)}</span>} sub={`${q.data.totals.scanned} of ${q.data.totals.checkpoints}`} />
            <Stat label="Missed checkpoints" value={<span className="num">{q.data.totals.missed}</span>} />
            <Stat label="Late tours" value={<span className="num">{q.data.totals.lateTours}</span>} />
            <Stat label="Avg between checkpoints" value={<span className="num">{q.data.totals.avgGapMins === null ? "—" : `${q.data.totals.avgGapMins} min`}</span>} />
          </div>
          {q.data.clients.length === 0 && <p className="rounded-md border border-dashed p-6 text-center text-[13px] text-muted-foreground">No patrols in this period.</p>}
          {q.data.clients.map((c) => (
            <section key={c.clientId ?? "none"} className="rounded-lg border bg-card">
              <header className="flex flex-wrap items-baseline justify-between gap-2 border-b px-4 py-2.5">
                <h2 className="!font-sans text-[13px] font-semibold !tracking-normal">{c.clientName}</h2>
                <span className="text-xs text-muted-foreground">
                  {pctText(c.completionPct)} of checkpoints{c.slaPct !== null ? ` (target ${c.slaPct}%)` : ""} · {c.missed} missed · {c.lateTours} late tours · {c.flagged} flagged
                </span>
              </header>
              <div className="overflow-x-auto">
                <table className="w-full text-[13px]">
                  <thead><tr className="text-left text-xs text-muted-foreground"><th className="px-4 py-1.5 font-medium">Patrol</th><th className="px-2 font-medium">Tours</th><th className="px-2 font-medium">Completion</th><th className="px-2 font-medium">Missed</th><th className="px-2 font-medium">Late</th><th className="px-2 font-medium">Avg gap</th></tr></thead>
                  <tbody className="divide-y">
                    {c.runs.map((r) => (
                      <tr key={r.runId}>
                        <td className="px-4 py-1.5"><span className="font-mono">{r.code}</span> {r.name}</td>
                        <td className="num px-2">{r.jobs}</td>
                        <td className={`num px-2 ${c.slaPct !== null && r.completionPct !== null && r.completionPct < c.slaPct ? "text-warning" : ""}`}>{pctText(r.completionPct)}</td>
                        <td className="num px-2">{r.missed}</td>
                        <td className="num px-2">{r.lateTours}</td>
                        <td className="num px-2">{r.avgGapMins === null ? "—" : `${r.avgGapMins} min`}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {c.missedCheckpoints.length > 0 && (
                <p className="border-t px-4 py-2 text-xs text-muted-foreground">Most missed: {c.missedCheckpoints.slice(0, 5).map((m) => `${m.name} (${m.count})`).join(", ")}</p>
              )}
            </section>
          ))}
        </>
      )}
    </div>
  );
}
