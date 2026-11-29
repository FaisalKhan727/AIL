"use client";
import * as React from "react";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { ArrowRight, SlidersHorizontal } from "lucide-react";
import { PageHeader } from "@/components/shell/page-header";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/fetcher";
import { fmtTime } from "@/lib/date";
import { money } from "@/lib/ops";
import { cn } from "@/lib/utils";
import { Stat } from "@/components/ops/kit";
import { ErrorState, Skeleton } from "@/components/ui/states";

interface Overview {
  at: string;
  live: { onDuty: number; rosteredNow: number; late: number; missed: number; noClockOut: number; unfilled: number; unconfirmed: number; sitesShort: number };
  today: { shifts: number; assigned: number; hours: number };
  week: {
    start: string; shifts: number; hours: number; wages: number; super: number; cost: number; revenue: number; grossProfit: number; margin: number | null;
    billedShare: number; overtimeHours: number; unratedEmployees: number; weeklyOtHours: number;
    approachingOvertime: { guardId: string; name: string; hours: number }[];
    sites: { siteId: string; name: string; revenue: number; cost: number; margin: number | null }[];
  };
  compliance: { expired: number; expiring30: number; unverified: number; overdueTraining: number };
  timesheets: { pending: number; disputed: number };
  actions: { key: string; severity: "critical" | "high" | "normal"; title: string; detail: string; href: string; cta: string }[];
}

const WIDGETS = [
  { key: "now", label: "Right now" },
  { key: "actions", label: "Action centre" },
  { key: "labour", label: "Labour cost this week" },
  { key: "sites", label: "Location margins" },
  { key: "overtime", label: "Overtime exposure" },
  { key: "compliance", label: "Compliance" },
] as const;
type WidgetKey = (typeof WIDGETS)[number]["key"];

function useHidden() {
  const [hidden, setHidden] = React.useState<Set<WidgetKey>>(new Set());
  React.useEffect(() => { try { setHidden(new Set(JSON.parse(localStorage.getItem("vigilo-overview-hidden") || "[]"))); } catch { /* ignore */ } }, []);
  const toggle = (k: WidgetKey) => setHidden((h) => {
    const n = new Set(h);
    if (n.has(k)) n.delete(k); else n.add(k);
    try { localStorage.setItem("vigilo-overview-hidden", JSON.stringify(Array.from(n))); } catch { /* ignore */ }
    return n;
  });
  return { hidden, toggle };
}

export default function OverviewPage() {
  const { data, isLoading, isError, refetch } = useQuery<Overview>({ queryKey: ["overview"], queryFn: () => api(`/api/overview`), refetchInterval: 60_000 });
  const { hidden, toggle } = useHidden();
  const [customise, setCustomise] = React.useState(false);
  const show = (k: WidgetKey) => !hidden.has(k);

  return (
    <>
      <PageHeader
        title="Overview"
        description={data ? `Updated ${fmtTime(data.at)}` : undefined}
        actions={
          <div className="relative">
            <Button variant="outline" onClick={() => setCustomise((v) => !v)} aria-expanded={customise}><SlidersHorizontal /> Customise</Button>
            {customise && (
              <div className="absolute right-0 top-10 z-20 w-60 rounded-lg border bg-popover p-1 shadow-[0_8px_24px_-8px_rgb(16_24_40/0.18)]">
                <div className="px-2 py-1.5 text-[12px] font-medium text-muted-foreground">Show on this page</div>
                {WIDGETS.map((w) => (
                  <label key={w.key} className="flex h-8 cursor-pointer items-center gap-2 rounded-md px-2 text-[13px] hover:bg-muted">
                    <input type="checkbox" checked={show(w.key)} onChange={() => toggle(w.key)} /> {w.label}
                  </label>
                ))}
              </div>
            )}
          </div>
        }
      />
      {isError ? <ErrorState onRetry={() => refetch()} /> : isLoading || !data ? <Skeleton rows={8} /> : (
        <div className="space-y-6">
          {show("now") && (
            <section aria-label="Right now">
              <div className="grid grid-cols-2 gap-px overflow-hidden rounded-lg border bg-border md:grid-cols-3 xl:grid-cols-6">
                <LinkStat href="/live" label="On duty now" value={data.live.onDuty} sub={`${data.live.rosteredNow} rostered now`} />
                <LinkStat href="/rosters" label="Shifts today" value={data.today.shifts} sub={`${data.today.shifts - data.today.assigned} without an employee`} warn={data.today.shifts > data.today.assigned} />
                <LinkStat href="/live" label="Not clocked in" value={data.live.missed} sub={`${data.live.late} more running late`} bad={data.live.missed > 0} />
                <LinkStat href="/live" label="Unfilled, next 12 h" value={data.live.unfilled} sub={`${data.live.unconfirmed} not yet confirmed`} bad={data.live.unfilled > 0} />
                <LinkStat href="/timesheets" label="Timesheets to approve" value={data.timesheets.pending} sub={data.timesheets.disputed ? `${data.timesheets.disputed} disputed` : "None disputed"} />
                <LinkStat href="/compliance" label="Licences expiring" value={data.compliance.expiring30} sub={`within 30 days · ${data.compliance.expired} expired`} warn={data.compliance.expired > 0} />
              </div>
            </section>
          )}

          <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_24rem]">
            <div className="min-w-0 space-y-6">
              {show("actions") && (
                <section>
                  <h2 className="text-section mb-2">Action centre</h2>
                  {data.actions.length === 0 ? (
                    <p className="rounded-lg border bg-card px-4 py-6 text-center text-[13px] text-muted-foreground">Nothing needs a decision right now.</p>
                  ) : (
                    <ol className="divide-y rounded-lg border bg-card">
                      {data.actions.map((a) => (
                        <li key={a.key} className="flex items-center gap-3 px-4 py-3">
                          <span className={cn("dot", a.severity === "critical" ? "text-destructive" : a.severity === "high" ? "text-warning" : "text-muted-foreground")} aria-label={a.severity} />
                          <div className="min-w-0 flex-1">
                            <div className="text-[14px] font-medium">{a.title}</div>
                            <div className="truncate text-[13px] text-muted-foreground">{a.detail}</div>
                          </div>
                          <Button size="sm" variant="outline" asChild><Link href={a.href}>{a.cta}</Link></Button>
                        </li>
                      ))}
                    </ol>
                  )}
                </section>
              )}
              {show("sites") && (
                <section>
                  <div className="mb-2 flex items-baseline justify-between"><h2 className="text-section">Location margins this week</h2><Link href="/analytics" className="text-[13px] text-primary hover:underline">Reports</Link></div>
                  <div className="overflow-x-auto rounded-lg border bg-card">
                    <table className="w-full text-[13px]">
                      <thead className="bg-muted/50 text-left text-[12px] text-muted-foreground"><tr><th className="h-9 px-3 font-medium">Location</th><th className="px-3 text-right font-medium">Billed</th><th className="px-3 text-right font-medium">Labour cost</th><th className="px-3 text-right font-medium">Margin</th></tr></thead>
                      <tbody>
                        {data.week.sites.length === 0 && <tr><td colSpan={4} className="px-3 py-6 text-center text-muted-foreground">No rostered hours at locations with a bill rate this week. Set bill rates under Locations.</td></tr>}
                        {data.week.sites.map((s) => (
                          <tr key={s.siteId} className="h-11 border-t">
                            <td className="px-3"><Link href={`/sites/${s.siteId}`} className="hover:underline">{s.name}</Link></td>
                            <td className="num px-3 text-right">{money(s.revenue)}</td>
                            <td className="num px-3 text-right">{money(s.cost)}</td>
                            <td className={cn("num px-3 text-right", s.margin !== null && s.margin < 15 ? "text-destructive" : "")}>{s.margin === null ? "—" : `${s.margin.toFixed(1)}%`}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </section>
              )}
            </div>

            <div className="space-y-6">
              {show("labour") && (
                <section>
                  <h2 className="text-section mb-2">Labour this week</h2>
                  <dl className="divide-y rounded-lg border bg-card text-[13px]">
                    <Row label="Rostered hours" value={`${data.week.hours.toFixed(1)} h`} sub={`${data.week.shifts} shifts`} />
                    <Row label="Wages (award rates)" value={money(data.week.wages)} />
                    <Row label={`Super`} value={money(data.week.super)} />
                    <Row label="Labour cost" value={money(data.week.cost)} strong />
                    <Row label="Billable revenue" value={money(data.week.revenue)} sub={`${data.week.billedShare.toFixed(0)}% of hours have a bill rate`} />
                    <Row label="Gross profit" value={money(data.week.grossProfit)} strong sub={data.week.margin === null ? "No billable hours" : `${data.week.margin.toFixed(1)}% margin`} />
                  </dl>
                  <p className="mt-2 text-[12px] text-muted-foreground">
                    From rostered times (worked times where clocked) with your pay rules. Excludes payroll tax and workers&apos; compensation.
                    {data.week.unratedEmployees > 0 && ` ${data.week.unratedEmployees} employee${data.week.unratedEmployees === 1 ? " has" : "s have"} no pay rate and ${data.week.unratedEmployees === 1 ? "is" : "are"} left out.`}
                  </p>
                </section>
              )}
              {show("overtime") && (
                <section>
                  <h2 className="text-section mb-2">Overtime exposure</h2>
                  <div className="rounded-lg border bg-card">
                    <div className="flex items-baseline justify-between border-b px-4 py-2.5 text-[13px]"><span className="text-muted-foreground">Overtime hours rostered</span><span className="num font-medium">{data.week.overtimeHours.toFixed(1)} h</span></div>
                    {data.week.approachingOvertime.length === 0 ? <p className="px-4 py-4 text-[13px] text-muted-foreground">Nobody is within 10% of {data.week.weeklyOtHours} hours this week.</p> : (
                      <ul className="divide-y">
                        {data.week.approachingOvertime.map((g) => (
                          <li key={g.guardId} className="flex items-center justify-between px-4 py-2.5 text-[13px]">
                            <Link href={`/guards/${g.guardId}`} className="hover:underline">{g.name}</Link>
                            <span className={cn("num", g.hours > data.week.weeklyOtHours ? "text-destructive" : "text-warning")}>{g.hours.toFixed(1)} / {data.week.weeklyOtHours} h</span>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                </section>
              )}
              {show("compliance") && (
                <section>
                  <h2 className="text-section mb-2">Compliance</h2>
                  <div className="divide-y rounded-lg border bg-card text-[13px]">
                    <Line href="/compliance" label="Expired licences" value={data.compliance.expired} bad />
                    <Line href="/compliance" label="Expiring within 30 days" value={data.compliance.expiring30} />
                    <Line href="/compliance" label="Waiting for verification" value={data.compliance.unverified} />
                    <Line href="/training" label="Overdue mandatory training" value={data.compliance.overdueTraining} bad />
                  </div>
                </section>
              )}
            </div>
          </div>
        </div>
      )}
    </>
  );
}

function LinkStat({ href, label, value, sub, bad, warn }: { href: string; label: string; value: number; sub: string; bad?: boolean; warn?: boolean }) {
  return (
    <Link href={href} className="block bg-card transition-colors hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/40">
      <Stat label={label} value={value} sub={sub} tone={bad ? "text-destructive" : warn ? "text-warning" : undefined} />
    </Link>
  );
}

function Row({ label, value, sub, strong }: { label: string; value: string; sub?: string; strong?: boolean }) {
  return (
    <div className="flex items-baseline justify-between gap-3 px-4 py-2.5">
      <dt className="text-muted-foreground">{label}{sub && <span className="block text-[12px]">{sub}</span>}</dt>
      <dd className={cn("num", strong && "font-semibold text-foreground")}>{value}</dd>
    </div>
  );
}

function Line({ href, label, value, bad }: { href: string; label: string; value: number; bad?: boolean }) {
  return (
    <Link href={href} className="flex items-center justify-between px-4 py-2.5 hover:bg-muted/40">
      <span>{label}</span>
      <span className="flex items-center gap-2"><span className={cn("num", value > 0 && bad ? "text-destructive" : "")}>{value}</span><ArrowRight className="h-3.5 w-3.5 text-muted-foreground" strokeWidth={1.75} /></span>
    </Link>
  );
}
