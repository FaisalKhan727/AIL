"use client";
import * as React from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Copy, ExternalLink, Printer, Send } from "lucide-react";
import { PageHeader } from "@/components/shell/page-header";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { useToast } from "@/components/ui/toast";
import { api } from "@/lib/fetcher";
import { fmtDateTime } from "@/lib/date";
import { resolvePeriod, type ReportPeriod } from "@/lib/service-reports";
import { BarList, Panel, Stat, auDate, useAct } from "@/components/ops/kit";
import { ResultPill } from "@/components/inspections/checklist-form";
import type { ServiceReportData } from "@/lib/server/service-reports";

type Report = ServiceReportData & object;
interface Issued { id: string; from: string; to: string; issuedAt: string; issuedBy: string; url: string }

const pct = (n: number | null) => (n === null ? "—" : `${n}%`);
const h1 = (n: number) => n.toLocaleString("en-AU", { maximumFractionDigits: 1, minimumFractionDigits: 1 });
const todayLocal = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };

export default function ServiceReportsPage() {
  const params = useSearchParams();
  const qc = useQueryClient();
  const act = useAct();
  const { toast } = useToast();
  const clients = useQuery<{ id: string; name: string; active: boolean }[]>({ queryKey: ["clients"], queryFn: () => api(`/api/clients`) });
  const [clientId, setClientId] = React.useState(params.get("clientId") ?? "");
  const [period, setPeriod] = React.useState<ReportPeriod>(params.get("from") ? "custom" : "month");
  const [date, setDate] = React.useState(todayLocal());
  const [custom, setCustom] = React.useState({ from: params.get("from") ?? "", to: params.get("to") ?? "" });
  React.useEffect(() => { if (!clientId && clients.data?.length) setClientId(clients.data.find((c) => c.active)?.id ?? clients.data[0].id); }, [clients.data, clientId]);

  const range = period === "custom" ? resolvePeriod({ from: custom.from, to: custom.to }) : resolvePeriod({ period, date });
  const report = useQuery<Report>({
    queryKey: ["service-report", clientId, range?.from, range?.to],
    queryFn: () => api(`/api/service-reports?clientId=${clientId}&from=${range!.from}&to=${range!.to}`),
    enabled: Boolean(clientId && range),
  });
  const issued = useQuery<Issued[]>({ queryKey: ["service-reports-issued", clientId], queryFn: () => api(`/api/service-reports/issued?clientId=${clientId}`), enabled: Boolean(clientId) });
  const r = report.data;

  async function issue() {
    if (!range) return;
    await act(async () => {
      const res = await api<{ url: string }>(`/api/service-reports`, { method: "POST", body: JSON.stringify({ clientId, ...range }) });
      await qc.invalidateQueries({ queryKey: ["service-reports-issued", clientId] });
      try { await navigator.clipboard.writeText(res.url); } catch { /* clipboard blocked */ }
    }, "Report issued", "The client's link is copied. The figures in it won't change.");
  }

  return (
    <>
      <PageHeader
        title="Service reports"
        description="What was delivered for a client over a week, a month or any period: hours, on-time starts, incidents, alarm response, patrols and inspections, from the records kept."
        actions={range && clientId ? (
          <>
            <Button asChild variant="outline"><Link href={`/print/service-reports/${clientId}?from=${range.from}&to=${range.to}`} target="_blank"><Printer className="h-4 w-4" /> Print or PDF</Link></Button>
            <Button onClick={issue} disabled={!r}><Send className="h-4 w-4" /> Issue report</Button>
          </>
        ) : null}
      />
      <div className="mb-4 flex flex-wrap items-end gap-2">
        <div className="space-y-1"><Label htmlFor="sr-client">Client</Label>
          <Select id="sr-client" value={clientId} onChange={(e) => setClientId(e.target.value)}>
            {clients.data?.length === 0 && <option value="">No clients yet</option>}
            {clients.data?.map((c) => <option key={c.id} value={c.id}>{c.name}{c.active ? "" : " (inactive)"}</option>)}
          </Select>
        </div>
        <div className="space-y-1"><Label htmlFor="sr-period">Period</Label>
          <Select id="sr-period" value={period} onChange={(e) => setPeriod(e.target.value as ReportPeriod)}>
            <option value="week">Week</option><option value="month">Month</option><option value="custom">Custom</option>
          </Select>
        </div>
        {period === "custom" ? (
          <>
            <div className="space-y-1"><Label htmlFor="sr-from">From</Label><Input id="sr-from" type="date" value={custom.from} onChange={(e) => setCustom({ ...custom, from: e.target.value })} /></div>
            <div className="space-y-1"><Label htmlFor="sr-to">To</Label><Input id="sr-to" type="date" value={custom.to} onChange={(e) => setCustom({ ...custom, to: e.target.value })} /></div>
          </>
        ) : (
          <div className="space-y-1"><Label htmlFor="sr-date">{period === "week" ? "Any day in the week" : "Any day in the month"}</Label><Input id="sr-date" type="date" value={date} onChange={(e) => setDate(e.target.value)} /></div>
        )}
        {range && <p className="pb-2 text-[13px] text-muted-foreground num" data-testid="sr-range">{auDate(range.from)} to {auDate(range.to)}</p>}
      </div>
      {!range && <p className="text-[13px] text-destructive">Choose a valid period of up to a year.</p>}
      {report.isError && <p className="text-[13px] text-destructive">{(report.error as Error).message}</p>}
      {report.isLoading && range && clientId && <p className="text-[13px] text-muted-foreground">Working out the figures…</p>}

      {r && (
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-px overflow-hidden rounded-lg border bg-border md:grid-cols-4" data-testid="sr-stats">
            <Stat label="Hours rostered" value={<span data-testid="sr-rostered">{h1(r.guarding.rosteredHours)}</span>} sub={`${r.guarding.shifts} shifts`} />
            <Stat label="Hours delivered" value={<span data-testid="sr-delivered">{h1(r.guarding.deliveredHours)}</span>} sub={`${pct(r.guarding.deliveredPct)} of rostered`} />
            <Stat label="On-time starts" value={<span data-testid="sr-ontime">{pct(r.guarding.onTimePct)}</span>} sub={`${r.guarding.onTime} of ${r.guarding.starts} within ${r.graceMins} min`} />
            <Stat label="Unfilled shifts" value={<span data-testid="sr-unfilled">{r.guarding.unfilled}</span>} sub={`${r.guarding.noShows} no-show${r.guarding.noShows === 1 ? "" : "s"}`} />
            <Stat label="Incidents" value={r.incidents.total} />
            <Stat label={`Alarms attended within ${r.alarms.slaMins} min`} value={<span data-testid="sr-alarm-sla">{pct(r.alarms.withinSlaPct)}</span>} sub={`${r.alarms.withinSla} of ${r.alarms.attended} attended · ${r.alarms.total} alarms`} />
            <Stat label="Patrol checkpoints" value={<span data-testid="sr-patrol">{pct(r.patrols.completionPct)}</span>} sub={`${r.patrols.scanned}/${r.patrols.stops} scanned · target ${r.patrols.slaPct}%`} tone={r.patrols.metSla === false ? "text-destructive" : undefined} />
            <Stat label="Inspections" value={r.inspections.total} sub={r.inspections.avgScore === null ? "None" : `Average ${r.inspections.avgScore}%`} />
          </div>
          <div className="grid gap-4 lg:grid-cols-2">
            <Panel title="Hours by location">
              {r.guarding.bySite.length === 0 ? <p className="text-[13px] text-muted-foreground">No shifts in this period.</p> : (
                <table className="w-full text-[13px]">
                  <thead><tr className="text-left text-muted-foreground"><th className="pb-1 font-medium">Location</th><th className="pb-1 text-right font-medium">Rostered</th><th className="pb-1 text-right font-medium">Delivered</th><th className="pb-1 text-right font-medium">%</th></tr></thead>
                  <tbody>{r.guarding.bySite.map((s) => <tr key={s.siteId} className="border-t"><td className="py-1">{s.name}</td><td className="num py-1 text-right">{h1(s.rosteredHours)}</td><td className="num py-1 text-right">{h1(s.deliveredHours)}</td><td className="num py-1 text-right">{pct(s.deliveredPct)}</td></tr>)}</tbody>
                </table>
              )}
            </Panel>
            <Panel title="Incidents by type">
              <BarList data={r.incidents.byType.map((x) => ({ label: x.key, value: x.count }))} empty="No incidents reported." />
            </Panel>
            <Panel title="Inspections">
              {r.inspections.rows.length === 0 ? <p className="text-[13px] text-muted-foreground">No inspections in this period.</p> : (
                <ul className="space-y-1.5 text-[13px]">
                  {r.inspections.rows.map((x) => <li key={x.id} className="flex items-center gap-2"><span className="num w-20 text-muted-foreground">{auDate(x.date)}</span><span className="flex-1 truncate">{x.siteName} · {x.template}</span><span className="num">{x.score}%</span><ResultPill result={x.result} /></li>)}
                </ul>
              )}
            </Panel>
            <Panel title="Issued reports">
              {!issued.data?.length ? <p className="text-[13px] text-muted-foreground">None issued to this client yet. Issuing freezes the figures and creates a read-only link for the client.</p> : (
                <ul className="space-y-1.5 text-[13px]" data-testid="sr-issued">
                  {issued.data.map((x) => (
                    <li key={x.id} className="flex items-center gap-2">
                      <span className="num flex-1">{auDate(x.from)} to {auDate(x.to)}<span className="block text-xs text-muted-foreground">Issued {fmtDateTime(x.issuedAt)} by {x.issuedBy}</span></span>
                      <Button size="sm" variant="ghost" aria-label="Copy link" onClick={async () => { try { await navigator.clipboard.writeText(x.url); toast({ title: "Link copied", variant: "success" }); } catch { toast({ title: "Copy blocked", description: x.url }); } }}><Copy className="h-3.5 w-3.5" /></Button>
                      <Button asChild size="sm" variant="ghost" aria-label="Open"><a href={x.url} target="_blank" rel="noreferrer"><ExternalLink className="h-3.5 w-3.5" /></a></Button>
                    </li>
                  ))}
                </ul>
              )}
            </Panel>
          </div>
        </div>
      )}
    </>
  );
}
