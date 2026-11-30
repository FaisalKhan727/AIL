"use client";
// Budgets per client and location (and the company) for a month or week,
// set inline, against actual to date and the forecast (actual plus what's
// rostered for the rest of the period).
import * as React from "react";
import Link from "next/link";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronDown, ChevronLeft, ChevronRight, Copy } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/select";
import { ErrorState, Skeleton } from "@/components/ui/states";
import { Pill, useAct, auDate, type Tone } from "@/components/ops/kit";
import { useToast } from "@/components/ui/toast";
import { api } from "@/lib/fetcher";
import { money } from "@/lib/ops";
import { cn } from "@/lib/utils";
import { BUDGET_STATUS_LABEL, shiftPeriodStart, type BudgetStatus, type Period } from "@/lib/profitability";
import type { budgetReport } from "@/lib/server/budgets";

type Report = Awaited<ReturnType<typeof budgetReport>>;
type Line = Report["company"];
type ClientLine = Report["clients"][number];

const STATUS_TONE: Record<BudgetStatus, Tone> = { on_track: "green", at_risk: "amber", over: "red" };
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const periodLabel = (period: Period, start: string, end: string) => period === "MONTH" ? `${MONTHS[Number(start.slice(5, 7)) - 1]} ${start.slice(0, 4)}` : `Week of ${auDate(start)} – ${auDate(end)}`;

const th = "h-9 px-3 text-left text-[12px] font-medium text-muted-foreground whitespace-nowrap";
const thr = cn(th, "text-right");
const td = "px-3 align-middle";
const tdr = cn(td, "num text-right whitespace-nowrap");

/** A money or hours box that saves when you leave it (if it changed). */
function BudgetInput({ value, label, onSave, step = "1" }: { value: number | null; label: string; onSave: (v: number | null) => Promise<boolean>; step?: string }) {
  const [v, setV] = React.useState(value === null ? "" : String(value));
  React.useEffect(() => { setV(value === null ? "" : String(value)); }, [value]);
  const commit = async () => {
    const next = v.trim() === "" ? null : Number(v);
    if (next !== null && !Number.isFinite(next)) { setV(value === null ? "" : String(value)); return; }
    if (next === value) return;
    if (!(await onSave(next))) setV(value === null ? "" : String(value));
  };
  return (
    <input
      type="number" inputMode="decimal" min="0" step={step} aria-label={label} value={v} placeholder="—"
      onChange={(e) => setV(e.target.value)} onBlur={commit} onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }}
      className="num h-9 w-28 rounded-md border border-input bg-card px-2 text-right text-[13px] placeholder:text-muted-foreground focus-visible:border-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/20"
    />
  );
}

function Cells({ l, save }: { l: Line; save: (l: Line, field: "labourCost" | "hours" | "revenue", v: number | null) => Promise<boolean> }) {
  const v = l.variance.labourCost;
  return (
    <>
      <td className={td}><BudgetInput label={`${l.name} labour budget`} value={l.budget.labourCost} onSave={(x) => save(l, "labourCost", x)} /></td>
      <td className={tdr}>{money(l.actual.labourCost)}</td>
      <td className={tdr}>{money(l.forecast.labourCost)}</td>
      <td className={cn(tdr, v && v.amount > 0 ? "text-destructive" : "")}>{v ? `${v.amount >= 0 ? "+" : "−"}${money(Math.abs(v.amount))}` : "—"}</td>
      <td className={td}>{l.status ? <Pill tone={STATUS_TONE[l.status]}>{BUDGET_STATUS_LABEL[l.status]}</Pill> : <span className="text-[12px] text-muted-foreground">No budget</span>}</td>
      <td className={cn(td, "hidden md:table-cell")}><BudgetInput label={`${l.name} hours budget`} value={l.budget.hours} onSave={(x) => save(l, "hours", x)} step="0.5" /></td>
      <td className={cn(tdr, "hidden md:table-cell")}>{l.forecast.hours.toFixed(1)} h</td>
      <td className={cn(td, "hidden lg:table-cell")}><BudgetInput label={`${l.name} revenue budget`} value={l.budget.revenue} onSave={(x) => save(l, "revenue", x)} /></td>
      <td className={cn(tdr, "hidden lg:table-cell")}>{money(l.forecast.revenue)}</td>
    </>
  );
}

export function BudgetsReport() {
  const [period, setPeriod] = React.useState<Period>("MONTH");
  const [start, setStart] = React.useState<string | null>(null);
  const [open, setOpen] = React.useState<Set<string>>(new Set());
  const qc = useQueryClient();
  const act = useAct();
  const { toast } = useToast();
  const key = ["budgets", period, start ?? "current"];
  const { data, isLoading, isError, refetch } = useQuery<Report>({ queryKey: key, queryFn: () => api(`/api/budgets?period=${period}${start ? `&start=${start}` : ""}`), placeholderData: (p) => p });

  const save = React.useCallback(async (l: Line, field: "labourCost" | "hours" | "revenue", v: number | null) => {
    if (!data) return false;
    const body = { scope: l.scope, scopeId: l.scopeId, period: data.period, periodStart: data.start, ...l.budget, [field]: v, notes: l.notes };
    const ok = await act(() => api("/api/budgets", { method: "PUT", body: JSON.stringify(body) }), "Budget saved");
    if (ok) await qc.invalidateQueries({ queryKey: ["budgets"] });
    return ok;
  }, [act, data, qc]);

  const move = (by: number) => data && setStart(shiftPeriodStart(data.period, data.start, by));
  const copy = async () => {
    if (!data) return;
    let copied = 0;
    const ok = await act(async () => { copied = (await api<{ copied: number }>("/api/budgets/copy", { method: "POST", body: JSON.stringify({ period: data.period, periodStart: data.start }) })).copied; });
    if (!ok) return;
    await qc.invalidateQueries({ queryKey: ["budgets"] });
    toast({ title: copied ? `Copied ${copied} ${copied === 1 ? "budget" : "budgets"}` : "Nothing new to copy", description: copied ? undefined : "Every budget from last period is already set here.", variant: "success" });
  };
  const toggle = (id: string) => setOpen((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex flex-wrap items-center gap-2">
          <Select className="w-32" value={period} aria-label="Budget period" onChange={(e) => { setPeriod(e.target.value as Period); setStart(null); }}>
            <option value="MONTH">Monthly</option><option value="WEEK">Weekly</option>
          </Select>
          <Button variant="outline" size="icon" aria-label="Previous period" disabled={!data} onClick={() => move(-1)}><ChevronLeft /></Button>
          <span className="min-w-[9rem] text-center text-[13px] font-medium" data-testid="budget-period">{data ? periodLabel(data.period, data.start, data.end) : "…"}</span>
          <Button variant="outline" size="icon" aria-label="Next period" disabled={!data} onClick={() => move(1)}><ChevronRight /></Button>
        </div>
        <Button variant="outline" disabled={!data?.previousHasBudgets} onClick={copy} title={data?.previousHasBudgets ? undefined : "No budgets were set for the previous period"}>
          <Copy className="h-4 w-4" /> Same as last {period === "MONTH" ? "month" : "week"}
        </Button>
      </div>

      {isError && <ErrorState onRetry={() => refetch()} />}
      {isLoading && !data && <Skeleton rows={6} />}
      {data && (
        <>
          <p className="text-[13px] text-muted-foreground">
            <span className="num">{data.daysElapsed}</span> of <span className="num">{data.days}</span> days gone. Actual is shifts started so far (approved timesheets, otherwise rostered times);
            forecast adds what&apos;s rostered for the rest of the period. Status follows the labour budget, or hours when only hours are set: at risk above 90%, over above 100%.
            {data.unassigned.shifts > 0 && ` ${data.unassigned.shifts} unassigned ${data.unassigned.shifts === 1 ? "shift isn't" : "shifts aren't"} in the forecast.`}
          </p>
          <div className="overflow-x-auto rounded-lg border bg-card">
            <table className="w-full text-[13px]" data-testid="budget-table">
              <thead className="bg-muted/50">
                <tr>
                  <th className={th}>Client or location</th>
                  <th className={th}>Labour budget</th>
                  <th className={thr}>Actual to date</th>
                  <th className={thr}>Forecast</th>
                  <th className={thr}>Variance</th>
                  <th className={th}>Status</th>
                  <th className={cn(th, "hidden md:table-cell")}>Hours budget</th>
                  <th className={cn(thr, "hidden md:table-cell")}>Forecast hours</th>
                  <th className={cn(th, "hidden lg:table-cell")}>Revenue budget</th>
                  <th className={cn(thr, "hidden lg:table-cell")}>Forecast revenue</th>
                </tr>
              </thead>
              <tbody>
                <tr className="h-11 border-t bg-muted/25 font-medium"><td className={td}>{data.company.name}</td><Cells l={data.company} save={save} /></tr>
                {data.clients.length === 0 && data.unattachedSites.length === 0 && (
                  <tr><td colSpan={10} className="px-3 py-8 text-center text-muted-foreground">No clients or locations yet. Add them under <Link href="/clients" className="text-primary hover:underline">Clients</Link>.</td></tr>
                )}
                {data.clients.map((c: ClientLine) => (
                  <React.Fragment key={c.scopeId}>
                    <tr className="h-11 border-t">
                      <td className={cn(td, "min-w-[11rem]")}>
                        <button className="flex items-center gap-1.5 text-left font-medium hover:underline" aria-expanded={open.has(c.scopeId!)} onClick={() => toggle(c.scopeId!)}>
                          {open.has(c.scopeId!) ? <ChevronDown className="h-4 w-4 shrink-0" /> : <ChevronRight className="h-4 w-4 shrink-0" />}
                          {c.name}
                          <span className="num text-[11px] font-normal text-muted-foreground">{c.sites.length}</span>
                        </button>
                      </td>
                      <Cells l={c} save={save} />
                    </tr>
                    {open.has(c.scopeId!) && c.sites.map((s) => (
                      <tr key={s.scopeId} className="h-11 border-t bg-muted/25">
                        <td className={cn(td, "pl-9")}><Link href={`/sites/${s.scopeId}`} className="text-primary hover:underline">{s.name}</Link></td>
                        <Cells l={s} save={save} />
                      </tr>
                    ))}
                  </React.Fragment>
                ))}
                {data.unattachedSites.map((s) => (
                  <tr key={s.scopeId} className="h-11 border-t">
                    <td className={td}><Link href={`/sites/${s.scopeId}`} className="text-primary hover:underline">{s.name}</Link> <span className="text-[12px] text-muted-foreground">no client</span></td>
                    <Cells l={s} save={save} />
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}
