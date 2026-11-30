"use client";
import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { CalendarPlus, Pencil, Plus, Trash2 } from "lucide-react";
import { PageHeader } from "@/components/shell/page-header";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/fetcher";
import { todayLocal, fmtTime } from "@/lib/date";
import { cn } from "@/lib/utils";
import { money } from "@/lib/ops";
import { scheduleLabel } from "@/lib/patrol/schedule";
import { DataTable, Pill, ResourceDialog, Stat, StatusPill, Tabs, auDate, useAct, type Col } from "@/components/ops/kit";
import { PatrolReportView } from "@/components/patrols/report";
import type { Run, SiteSummary } from "@/components/patrols/types";

interface Job {
  id: string; date: string; tour: number; status: string; guardId: string | null; guardName: string | null; stopCount: number; rate: string; scanned: number; missed: number; flagged: number;
  late: boolean; alerts: number; billable: number; invoiceId: string | null; startedAt: string | null; completedAt: string | null; windowStart: string | null;
  run: { code: string; name: string; client: { name: string } | null; vehicle: { code: string; rego: string } | null };
}
interface JobsResp { jobs: Job[]; guards: { id: string; name: string }[] }
type Tab = "jobs" | "runs" | "checkpoints" | "report";
const TABS: Tab[] = ["jobs", "runs", "checkpoints", "report"];

export default function PatrolsPage() {
  const qc = useQueryClient();
  const act = useAct();
  const router = useRouter();
  const [tab, setTabState] = React.useState<Tab>("jobs");
  // ?tab= without useSearchParams (no Suspense boundary needed).
  React.useEffect(() => { const t = new URLSearchParams(window.location.search).get("tab") as Tab | null; if (t && TABS.includes(t)) setTabState(t); }, []);
  const setTab = (t: Tab) => { setTabState(t); window.history.replaceState(null, "", t === "jobs" ? "/patrols" : `/patrols?tab=${t}`); };

  const jobs = useQuery<JobsResp>({ queryKey: ["patrol-jobs"], queryFn: () => api(`/api/patrol-jobs`), refetchInterval: 10_000 });
  const runs = useQuery<Run[]>({ queryKey: ["patrol-runs"], queryFn: () => api(`/api/patrol-runs`) });
  const sites = useQuery<SiteSummary[]>({ queryKey: ["patrol-sites"], queryFn: () => api("/api/patrol-sites"), enabled: tab === "checkpoints" });
  const [schedOpen, setSchedOpen] = React.useState(false);

  const refresh = () => { qc.invalidateQueries({ queryKey: ["patrol-jobs"] }); qc.invalidateQueries({ queryKey: ["patrol-runs"] }); };
  const all = jobs.data?.jobs ?? [];
  const today = todayLocal();
  const todays = all.filter((j) => j.date.slice(0, 10) === today);

  const jCols: Col<Job>[] = [
    { h: "Date", c: (j) => <span className="num whitespace-nowrap text-[13px]">{auDate(j.date)}{j.windowStart ? <span className="block text-xs text-muted-foreground">{fmtTime(j.windowStart)}{j.tour > 1 ? ` · tour ${j.tour}` : ""}</span> : null}</span> },
    { h: "Patrol", c: (j) => <><span className="font-mono font-medium">{j.run.code}</span> <span className="text-muted-foreground">{j.run.name}</span></> },
    { h: "Client", c: (j) => j.run.client?.name ?? <span className="text-muted-foreground">—</span> },
    { h: "Guard", c: (j) => j.guardName ?? <Pill tone="amber">Unassigned</Pill> },
    { h: "Status", c: (j) => <span className="flex flex-wrap gap-1"><StatusPill status={j.status} className={j.status === "ACTIVE" ? "[&]:animate-pulse" : undefined} />{j.late && <Pill tone="red">Late</Pill>}</span> },
    { h: "Checkpoints", c: (j) => (
      <span className="flex items-center gap-2">
        <span className="h-1.5 w-20 overflow-hidden rounded-full bg-muted"><span className={cn("block h-full", j.missed ? "bg-warning" : "bg-success")} style={{ width: `${(j.scanned / Math.max(1, j.stopCount)) * 100}%` }} /></span>
        <span className="num text-xs">{j.scanned}/{j.stopCount}</span>
        {j.missed > 0 && <span className="num text-xs text-destructive">{j.missed} missed</span>}
        {j.flagged > 0 && <span className="num text-xs text-warning">{j.flagged} flagged</span>}
      </span>
    ) },
    { h: "Billable", c: (j) => (j.status === "SCHEDULED" || j.status === "ACTIVE" ? <span className="text-muted-foreground">—</span> : <span className="num">{money(j.billable)}</span>), className: "text-right" },
    { h: "Invoiced", c: (j) => (j.invoiceId ? <Pill tone="green">Yes</Pill> : <span className="text-muted-foreground">—</span>) },
  ];
  const rCols: Col<Run>[] = [
    { h: "Patrol", c: (r) => <><span className="font-mono font-medium">{r.code}</span>{!r.active && <Pill tone="grey" className="ml-2">Inactive</Pill>}</> },
    { h: "Name", c: (r) => r.name },
    { h: "Client", c: (r) => r.client?.name ?? <span className="text-warning">No client: can&apos;t be invoiced</span> },
    { h: "Sites", c: (r) => <span className="text-[13px]">{r.sites.map((s) => s.site.name).join(", ") || <span className="text-muted-foreground">—</span>}</span> },
    { h: "Checkpoints", c: (r) => <span className="num">{r.routeItems.length}</span> },
    { h: "Schedule", c: (r) => <span className="text-xs text-muted-foreground">{scheduleLabel(r)}{r.randomise ? " · shuffled" : r.enforceOrder ? " · in order" : ""}</span> },
    { h: "Rate", c: (r) => <span className="num">{money(r.rate)}</span>, className: "text-right" },
    { h: "Jobs", c: (r) => <span className="num">{r._count.jobs}</span> },
    { h: "", c: (r) => (
      <span className="flex" onClick={(e) => e.stopPropagation()}>
        <Button asChild size="sm" variant="ghost" className="px-2" aria-label={`Edit ${r.code}`}><Link href={`/patrols/${r.id}/edit`}><Pencil className="h-3.5 w-3.5" /></Link></Button>
        <Button size="sm" variant="ghost" className="px-2 text-destructive" aria-label={`Delete ${r.code}`} onClick={async () => {
          if (!confirm(`Delete patrol ${r.code}?`)) return;
          if (await act(() => api(`/api/patrol-runs/${r.id}`, { method: "DELETE" }), "Patrol deleted")) refresh();
        }}><Trash2 className="h-3.5 w-3.5" /></Button>
      </span>
    ) },
  ];
  const sCols: Col<SiteSummary>[] = [
    { h: "Site", c: (s) => <><span className="font-medium">{s.name}</span>{!s.active && <Pill tone="grey" className="ml-2">Inactive</Pill>}<span className="block text-xs text-muted-foreground">{s.address}</span></> },
    { h: "Client", c: (s) => s.client?.name ?? <span className="text-muted-foreground">—</span> },
    { h: "Sub-sites", c: (s) => <span className="num">{s._count.zones}</span> },
    { h: "Checkpoints", c: (s) => <span className="num">{s._count.checkpoints}</span> },
    { h: "Patrols", c: (s) => <span className="num">{s._count.patrolRuns}</span> },
  ];

  return (
    <>
      <PageHeader
        title="Patrols"
        description="Patrol routes across sites and sub-sites, the checkpoints guards scan, tonight's tours and how they went."
        actions={
          <>
            <Button variant="outline" disabled={!runs.data?.some((r) => r.active)} onClick={() => setSchedOpen(true)}><CalendarPlus className="h-4 w-4" /> Schedule job</Button>
            <Button asChild><Link href="/patrols/new"><Plus className="h-4 w-4" /> New patrol</Link></Button>
          </>
        }
      />
      <p className="mb-4 rounded-md border bg-card px-3 py-2 text-xs text-muted-foreground">
        Patrols are billed to clients per completed tour. They are separate from shifts and have no effect on timesheets or payroll.
      </p>
      <div className="mb-4 grid grid-cols-2 gap-px overflow-hidden rounded-lg border bg-border lg:grid-cols-4">
        <Stat label="In progress" value={all.filter((j) => j.status === "ACTIVE").length} tone="text-cyan" />
        <Stat label="Scheduled today" value={todays.length} sub={`${todays.filter((j) => j.status === "COMPLETED").length} completed, ${todays.filter((j) => j.late).length} late`} />
        <Stat label="Missed checkpoints (14 days)" value={all.reduce((n, j) => n + j.missed, 0)} />
        <Stat label="Uninvoiced work" value={money(all.filter((j) => !j.invoiceId).reduce((n, j) => n + j.billable, 0))} />
      </div>
      <Tabs value={tab} onChange={setTab} tabs={[{ key: "jobs", label: "Jobs", count: all.length }, { key: "runs", label: "Patrols", count: runs.data?.length }, { key: "checkpoints", label: "Sites and checkpoints" }, { key: "report", label: "Report" }]} />
      {tab === "jobs" && <DataTable cols={jCols} rows={all} loading={jobs.isLoading} onRow={(j) => router.push(`/patrols/jobs/${j.id}`)} empty="Nothing scheduled in the last or next two weeks. Create a patrol, then schedule a job or give it a schedule." />}
      {tab === "runs" && <DataTable cols={rCols} rows={runs.data ?? []} loading={runs.isLoading} error={runs.isError} onRetry={() => runs.refetch()} onRow={(r) => router.push(`/patrols/${r.id}/edit`)} empty="No patrols yet. Create one with New patrol." />}
      {tab === "checkpoints" && <DataTable cols={sCols} rows={sites.data ?? []} loading={sites.isLoading} onRow={(s) => router.push(`/patrols/sites/${s.id}`)} empty="No sites yet." />}
      {tab === "report" && <PatrolReportView />}

      <ResourceDialog
        open={schedOpen}
        onOpenChange={setSchedOpen}
        title="Schedule patrol job"
        description="The guard sees it in their app on the day."
        endpoint="/api/patrol-jobs"
        initial={{ date: today, tour: 1 }}
        onSaved={refresh}
        fields={[
          { name: "runId", label: "Patrol", type: "select", required: true, options: (runs.data ?? []).filter((r) => r.active).map((r) => ({ value: r.id, label: `${r.code} — ${r.name} (${r.routeItems.length} checkpoints)` })) },
          { name: "date", label: "Date", type: "date", required: true, half: true },
          { name: "tour", label: "Tour", type: "number", half: true, hint: "Use 2, 3… for more tours on the same day." },
          { name: "guardId", label: "Guard", type: "select", options: (jobs.data?.guards ?? []).map((g) => ({ value: g.id, label: g.name })) },
        ]}
      />
    </>
  );
}
