"use client";
// Profitability: labour cost (award engine) against billable revenue (bill
// rates) for a date range, by client and location, employee and week, with
// what was actually invoiced and paid alongside. Every figure comes from
// /api/reports/profitability; nothing is estimated on this page.
import * as React from "react";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { ChevronDown, ChevronRight, Download } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { EmptyState, ErrorState, Skeleton } from "@/components/ui/states";
import { Panel, Pill, Stat, Tabs, auDate } from "@/components/ops/kit";
import { api } from "@/lib/fetcher";
import { money } from "@/lib/ops";
import { cn } from "@/lib/utils";
import { PRESETS, PRESET_LABEL, type Preset, type Totals } from "@/lib/profitability";
import type { profitabilityReport } from "@/lib/server/profitability";

type Report = Awaited<ReturnType<typeof profitabilityReport>>;
type Row = Report["employees"][number];
type ClientRow = Report["clients"][number];

const hrs = (n: number) => `${n.toLocaleString("en-AU", { minimumFractionDigits: 1, maximumFractionDigits: 1 })} h`;
/** Money with a real minus sign in front of the dollar sign. */
const smoney = (n: number) => (n < 0 ? `−${money(-n)}` : money(n));
const pct = (n: number | null) => (n === null ? "—" : `${n.toFixed(1)}%`);
const marginTone = (p: number | null) => (p === null ? "" : p < 0 ? "text-destructive" : p < 15 ? "text-warning" : "");

/** Revenue and labour cost per week (or month), as paired bars. Exact values in each bar's title and in the table below. */
function TrendBars({ data }: { data: (Totals & { id: string })[] }) {
  if (!data.some((d) => d.revenue || d.cost)) return <p className="py-6 text-center text-[13px] text-muted-foreground">No costed or billable hours in this range.</p>;
  const W = Math.max(320, data.length * 56), H = 180, PL = 52, PB = 22, PT = 8;
  const max = Math.max(1, ...data.map((d) => Math.max(d.revenue, d.cost)));
  const slot = (W - PL - 8) / data.length;
  const bw = Math.min(18, slot / 2 - 4);
  const y = (v: number) => PT + (1 - v / max) * (H - PT - PB);
  const ticks = [0, max / 2, max];
  return (
    <div>
      <div className="mb-2 flex gap-4 text-xs text-muted-foreground">
        <span className="flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-sm bg-primary" /> Revenue</span>
        <span className="flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-sm bg-foreground/35" /> Labour cost</span>
      </div>
      <div className="overflow-x-auto">
        <svg viewBox={`0 0 ${W} ${H}`} style={{ minWidth: Math.min(W, 640) }} className="w-full" role="img" aria-label="Revenue and labour cost by period">
          {ticks.map((t) => (
            <g key={t}>
              <line x1={PL} x2={W} y1={y(t)} y2={y(t)} stroke="currentColor" className="text-border" strokeWidth="1" />
              <text x={PL - 6} y={y(t) + 3} textAnchor="end" className="fill-muted-foreground font-mono" fontSize="10">${Math.round(t).toLocaleString("en-AU")}</text>
            </g>
          ))}
          {data.map((d, i) => {
            const x0 = PL + i * slot + slot / 2;
            return (
              <g key={d.id}>
                <rect x={x0 - bw - 1} y={y(d.revenue)} width={bw} height={Math.max(0, H - PB - y(d.revenue))} className="fill-primary" rx="1.5">
                  <title>{`${auDate(d.id)}: revenue ${money(d.revenue)}`}</title>
                </rect>
                <rect x={x0 + 1} y={y(d.cost)} width={bw} height={Math.max(0, H - PB - y(d.cost))} className="fill-foreground/35" rx="1.5">
                  <title>{`${auDate(d.id)}: labour cost ${money(d.cost)}${d.marginPct === null ? "" : `, margin ${d.marginPct.toFixed(1)}%`}`}</title>
                </rect>
                <text x={x0} y={H - 6} textAnchor="middle" className="fill-muted-foreground font-mono" fontSize="10">{d.id.slice(8)}/{d.id.slice(5, 7)}</text>
              </g>
            );
          })}
        </svg>
      </div>
    </div>
  );
}

const th = "h-9 px-3 text-left text-[12px] font-medium text-muted-foreground whitespace-nowrap";
const thr = cn(th, "text-right");
const td = "px-3 align-middle";
const tdr = cn(td, "num text-right whitespace-nowrap");

function FigureCells({ r, actual }: { r: Totals; actual?: Row["actual"] }) {
  return (
    <>
      <td className={tdr}>{hrs(r.hours)}{r.estimatedHours > 0 && <span className="ml-1 text-[11px] text-muted-foreground" title={`${hrs(r.estimatedHours)} estimated from the roster`}>est {Math.round((r.estimatedHours / Math.max(r.hours, 0.01)) * 100)}%</span>}</td>
      <td className={tdr}>{money(r.cost)}</td>
      <td className={tdr}>{r.billedHours === 0 && r.unratedHours > 0 ? <span className="font-sans text-muted-foreground">No bill rate</span> : money(r.revenue)}</td>
      <td className={cn(tdr, marginTone(r.marginPct))}>{smoney(r.margin)}</td>
      <td className={cn(tdr, marginTone(r.marginPct))}>{pct(r.marginPct)}</td>
      <td className={cn(tdr, "hidden md:table-cell")}>{r.otHours ? hrs(r.otHours) : "—"}</td>
      <td className={cn(tdr, "hidden lg:table-cell")}>{actual ? (actual.invoiced ? money(actual.invoiced) : "—") : ""}</td>
    </>
  );
}

function Head({ first }: { first: string }) {
  return (
    <thead className="bg-muted/50">
      <tr>
        <th className={th}>{first}</th>
        <th className={thr}>Hours</th>
        <th className={thr}>Labour cost</th>
        <th className={thr}>Revenue</th>
        <th className={thr}>Margin</th>
        <th className={thr}>Margin %</th>
        <th className={cn(thr, "hidden md:table-cell")}>Overtime</th>
        <th className={cn(thr, "hidden lg:table-cell")}>Invoiced</th>
      </tr>
    </thead>
  );
}

function ClientTable({ clients }: { clients: ClientRow[] }) {
  const [open, setOpen] = React.useState<Set<string>>(new Set());
  if (!clients.length) return <EmptyState title="No shifts in this range">Roster shifts or pick another range to see profitability by client.</EmptyState>;
  const toggle = (id: string) => setOpen((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  return (
    <div className="overflow-x-auto rounded-lg border bg-card">
      <table className="w-full text-[13px]" data-testid="profit-clients">
        <Head first="Client" />
        <tbody>
          {clients.map((c) => (
            <React.Fragment key={c.id}>
              <tr className="h-11 border-t">
                <td className={cn(td, "min-w-[11rem]")}>
                  <button className="flex items-center gap-1.5 text-left font-medium hover:underline" aria-expanded={open.has(c.id)} onClick={() => toggle(c.id)}>
                    {open.has(c.id) ? <ChevronDown className="h-4 w-4 shrink-0" /> : <ChevronRight className="h-4 w-4 shrink-0" />}
                    {c.name}
                    <span className="num text-[11px] font-normal text-muted-foreground">{c.sites.length}</span>
                  </button>
                </td>
                <FigureCells r={c} actual={c.actual} />
              </tr>
              {open.has(c.id) && c.sites.map((s) => (
                <tr key={s.id} className="h-11 border-t bg-muted/25">
                  <td className={cn(td, "pl-9")}><Link href={`/sites/${s.id}`} className="text-primary hover:underline">{s.name}</Link></td>
                  <FigureCells r={s} actual={s.actual} />
                </tr>
              ))}
            </React.Fragment>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function EmployeeTable({ rows }: { rows: Row[] }) {
  if (!rows.length) return <EmptyState title="No assigned shifts in this range" />;
  return (
    <div className="overflow-x-auto rounded-lg border bg-card">
      <table className="w-full text-[13px]">
        <thead className="bg-muted/50">
          <tr>
            <th className={th}>Employee</th>
            <th className={thr}>Hours</th>
            <th className={thr}>Labour cost</th>
            <th className={cn(thr, "hidden md:table-cell")}>Overtime</th>
            <th className={cn(thr, "hidden md:table-cell")}>Penalty share</th>
            <th className={thr}>Revenue</th>
            <th className={thr}>Margin %</th>
            <th className={cn(thr, "hidden lg:table-cell")}>Paid (pay runs)</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id} className="h-11 border-t">
              <td className={cn(td, "min-w-[10rem]")}>
                <Link href={`/guards/${r.id}`} className="text-primary hover:underline">{r.name}</Link>
                {r.uncostedShifts > 0 && <Pill tone="amber" className="ml-2">No pay rate</Pill>}
              </td>
              <td className={tdr}>{hrs(r.hours)}</td>
              <td className={tdr}>{money(r.cost)}</td>
              <td className={cn(tdr, "hidden md:table-cell")}>{r.otHours ? `${hrs(r.otHours)} · ${money(r.otCost)}` : "—"}</td>
              <td className={cn(tdr, "hidden md:table-cell")}>{pct(r.penaltyShare)}</td>
              <td className={tdr}>{money(r.revenue)}</td>
              <td className={cn(tdr, marginTone(r.marginPct))}>{pct(r.marginPct)}</td>
              <td className={cn(tdr, "hidden lg:table-cell")}>{r.actual.paidPayroll ? money(r.actual.paidPayroll) : "—"}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function TrendTable({ rows }: { rows: (Totals & { id: string })[] }) {
  return (
    <div className="overflow-x-auto rounded-lg border bg-card">
      <table className="w-full text-[13px]">
        <thead className="bg-muted/50"><tr><th className={th}>Starting</th><th className={thr}>Hours</th><th className={thr}>Labour cost</th><th className={thr}>Revenue</th><th className={thr}>Margin</th><th className={thr}>Margin %</th></tr></thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id} className="h-11 border-t">
              <td className={cn(td, "num")}>{auDate(r.id)}</td>
              <td className={tdr}>{hrs(r.hours)}</td>
              <td className={tdr}>{money(r.cost)}</td>
              <td className={tdr}>{money(r.revenue)}</td>
              <td className={cn(tdr, marginTone(r.marginPct))}>{smoney(r.margin)}</td>
              <td className={cn(tdr, marginTone(r.marginPct))}>{pct(r.marginPct)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Estimate vs what the books say, or why there's nothing to compare yet. */
function Compare({ label, estimate, actual, has, emptyText }: { label: string; estimate: number; actual: number; has: boolean; emptyText: string }) {
  const diff = actual - estimate;
  return (
    <div className="flex flex-col gap-0.5 border-b px-4 py-3 last:border-0 sm:flex-row sm:items-baseline sm:justify-between">
      <span className="text-[13px] text-muted-foreground">{label}</span>
      {has ? (
        <span className="num text-[13px]">
          {money(actual)} <span className="text-muted-foreground">vs {money(estimate)} calculated</span>
          <span className={cn("ml-2", Math.abs(diff) < 0.005 ? "text-muted-foreground" : "")}>{diff >= 0 ? "+" : "−"}{money(Math.abs(diff))}</span>
        </span>
      ) : <span className="text-[13px] text-muted-foreground">{emptyText}</span>}
    </div>
  );
}

async function exportXlsx(d: Report) {
  // Loaded on demand: the spreadsheet library is large.
  const XLSX = await import("xlsx");
  const fig = (r: Totals) => ({
    Hours: r.hours, "Actual hours": r.actualHours, "Estimated hours": r.estimatedHours, Wages: r.wages, Super: r.super, Allowances: r.allowances, "Labour cost": r.cost,
    Revenue: r.revenue, "Margin $": r.margin, "Margin %": r.marginPct ?? "", "Overtime hours": r.otHours, "Overtime cost": r.otCost, "Penalty share %": r.penaltyShare ?? "",
    "Unbilled approved hours": r.unbilledApprovedHours, "Hours with no bill rate": r.unratedHours,
  });
  const wb = XLSX.utils.book_new();
  const add = (name: string, rows: Record<string, unknown>[]) => XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(rows.length ? rows : [{ Note: "No data in this range" }]), name);
  add("Summary", [{ From: d.start, To: d.end, ...fig(d.summary), Invoiced: d.summary.actual.invoiced, "Paid payroll": d.summary.actual.paidPayroll }]);
  add("By client", d.clients.map((c) => ({ Client: c.name, ...fig(c), Invoiced: c.actual.invoiced, "Paid payroll": c.actual.paidPayroll })));
  add("By location", d.clients.flatMap((c) => c.sites.map((s) => ({ Client: c.name, Location: s.name, ...fig(s), Invoiced: s.actual.invoiced, "Paid payroll": s.actual.paidPayroll }))));
  add("By employee", d.employees.map((e) => ({ Employee: e.name, ...fig(e), "Paid payroll": e.actual.paidPayroll })));
  add("By week", d.weeks.map((w) => ({ "Week starting": w.id, ...fig(w) })));
  add("By month", d.months.map((m) => ({ Month: m.id.slice(0, 7), ...fig(m) })));
  add("No bill rate", d.unratedSites.map((s) => ({ Location: s.name, Client: s.clientName, Hours: s.hours })));
  XLSX.writeFile(wb, `vigilo-profitability-${d.start}-to-${d.end}.xlsx`);
}

export function ProfitabilityReport() {
  const [preset, setPreset] = React.useState<Preset | "custom">("this_month");
  const [custom, setCustom] = React.useState({ start: "", end: "" });
  const [view, setView] = React.useState<"clients" | "employees" | "weeks">("clients");
  const qs = preset === "custom" ? `start=${custom.start}&end=${custom.end}` : `preset=${preset}`;
  const ready = preset !== "custom" || (custom.start && custom.end && custom.start <= custom.end);
  const { data, isLoading, isError, refetch, isFetching } = useQuery<Report>({ queryKey: ["profitability", qs], queryFn: () => api(`/api/reports/profitability?${qs}`), enabled: Boolean(ready), placeholderData: (prev) => prev });
  const s = data?.summary;

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div className="flex flex-wrap items-end gap-2">
          <Select className="w-40" value={preset} aria-label="Date range" onChange={(e) => {
            const v = e.target.value as Preset | "custom";
            if (v === "custom" && data) setCustom({ start: data.start, end: data.end });
            setPreset(v);
          }}>
            {PRESETS.map((p) => <option key={p} value={p}>{PRESET_LABEL[p]}</option>)}
            <option value="custom">Custom range</option>
          </Select>
          {preset === "custom" && (
            <>
              <Input type="date" className="w-40" aria-label="From" value={custom.start} onChange={(e) => setCustom((c) => ({ ...c, start: e.target.value }))} />
              <Input type="date" className="w-40" aria-label="To" value={custom.end} onChange={(e) => setCustom((c) => ({ ...c, end: e.target.value }))} />
            </>
          )}
          {data && <span className="num pb-2 text-[12px] text-muted-foreground" data-testid="profit-range">{auDate(data.start)} – {auDate(data.end)}{isFetching ? " · updating…" : ""}</span>}
        </div>
        <Button variant="outline" disabled={!data} onClick={() => data && exportXlsx(data)}><Download className="h-4 w-4" /> Export to Excel</Button>
      </div>

      {isError && <ErrorState onRetry={() => refetch()} />}
      {isLoading && !data && <Skeleton rows={6} />}
      {data && s && (
        <>
          <div className="grid grid-cols-2 gap-px overflow-hidden rounded-lg border bg-border md:grid-cols-3 xl:grid-cols-6" data-testid="profit-summary">
            <Stat label="Revenue" value={<span className="num">{money(s.revenue)}</span>} sub={`${hrs(s.billedHours)} billable`} />
            <Stat label="Labour cost" value={<span className="num">{money(s.cost)}</span>} sub={`Incl. ${money(s.super)} super`} />
            <Stat label="Margin" value={<span className={cn("num", marginTone(s.marginPct))}>{smoney(s.margin)}</span>} sub={s.marginPct === null ? "No billable hours" : `${s.marginPct.toFixed(1)}% of revenue`} />
            <Stat label="Hours" value={<span className="num">{hrs(s.hours)}</span>} sub={s.estimatedHours ? `${hrs(s.estimatedHours)} estimated` : "All approved"} />
            <Stat label="Overtime" value={<span className="num">{hrs(s.otHours)}</span>} sub={`${money(s.otCost)} overtime pay`} />
            <Stat label="Penalty share" value={<span className="num">{pct(s.penaltyShare)}</span>} sub="Nights, weekends, holidays" />
          </div>

          {(s.estimatedHours > 0 || data.unratedSites.length > 0 || data.noPayRate.length > 0 || data.unassigned.shifts > 0) && (
            <div className="space-y-1.5 rounded-lg border bg-card px-4 py-3 text-[13px]" data-testid="profit-notes">
              {s.estimatedHours > 0 && <p><span className="font-medium">{hrs(s.estimatedHours)} estimated.</span> <span className="text-muted-foreground">Shifts without an approved timesheet are costed and billed at their rostered times.</span></p>}
              {data.unratedSites.length > 0 && (
                <p>
                  <span className="font-medium">{data.unratedSites.length} {data.unratedSites.length === 1 ? "location has" : "locations have"} no bill rate</span>
                  <span className="text-muted-foreground"> ({hrs(s.unratedHours)}, no revenue counted): </span>
                  {data.unratedSites.slice(0, 6).map((u, i) => <React.Fragment key={u.id}>{i > 0 && ", "}<Link className="text-primary hover:underline" href={`/sites/${u.id}`}>{u.name}</Link></React.Fragment>)}
                  {data.unratedSites.length > 6 && "…"}
                  <span className="text-muted-foreground">. Set rates under </span><Link className="text-primary hover:underline" href="/invoicing/rates">Bill rates</Link>.
                </p>
              )}
              {data.noPayRate.length > 0 && (
                <p>
                  <span className="font-medium">{data.noPayRate.length} {data.noPayRate.length === 1 ? "employee has" : "employees have"} no pay rate</span>
                  <span className="text-muted-foreground">, so their labour cost is left out: </span>
                  {data.noPayRate.slice(0, 6).map((g, i) => <React.Fragment key={g.id}>{i > 0 && ", "}<Link className="text-primary hover:underline" href={`/guards/${g.id}`}>{g.name}</Link></React.Fragment>)}
                  {data.noPayRate.length > 6 && "…"}
                </p>
              )}
              {data.unassigned.shifts > 0 && <p><span className="font-medium">{data.unassigned.shifts} unassigned {data.unassigned.shifts === 1 ? "shift" : "shifts"}</span> <span className="text-muted-foreground">({hrs(data.unassigned.hours)}) aren&apos;t counted until someone is assigned.</span></p>}
            </div>
          )}

          <Panel title="Calculated vs actual">
            <div className="-m-4">
              <Compare label="Invoiced revenue (not void)" estimate={s.revenue} actual={s.actual.invoiced} has={data.summary.hasInvoices} emptyText="No invoices dated in this range yet." />
              <Compare label="Paid payroll (finalised pay runs, incl. super)" estimate={s.cost} actual={s.actual.paidPayroll} has={data.summary.hasPayRuns} emptyText="No finalised pay runs cover this range yet." />
              <div className="flex items-baseline justify-between gap-3 px-4 py-3">
                <span className="text-[13px] text-muted-foreground">Approved hours not yet invoiced</span>
                <span className="num text-[13px]" data-testid="unbilled-hours">{hrs(s.unbilledApprovedHours)}</span>
              </div>
            </div>
          </Panel>

          <Tabs
            tabs={[{ key: "clients", label: "By client", count: data.clients.length }, { key: "employees", label: "By employee", count: data.employees.length }, { key: "weeks", label: "Trend by week" }]}
            value={view}
            onChange={setView}
          />
          {view === "clients" && <ClientTable clients={data.clients} />}
          {view === "employees" && <EmployeeTable rows={data.employees} />}
          {view === "weeks" && (
            <div className="space-y-4">
              <Panel title="Revenue and labour cost by week"><TrendBars data={data.weeks} /></Panel>
              <TrendTable rows={data.weeks} />
            </div>
          )}
        </>
      )}
    </div>
  );
}
