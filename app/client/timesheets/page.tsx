"use client";
import * as React from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { formatInTimeZone } from "date-fns-tz";
import { Check, ChevronLeft, ChevronRight, PencilLine } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DateTimeRange } from "@/components/ui/time-input";
import { ErrorState, Skeleton } from "@/components/ui/states";
import { api } from "@/lib/fetcher";
import { Stat, useAct } from "@/components/ops/kit";
import { Empty, PortalHeading, StatGrid, hrs, useClientMe, useFormat } from "@/components/client-portal/shell";
import { ApprovalBadge, QueryBadge } from "@/components/client-portal/badges";
import type { ClientApprovalStatus } from "@/lib/client-timesheets";

interface Query { id: string; status: string; proposedStart: string | null; proposedEnd: string | null; proposedBreakMins: number | null; reason: string; createdBy: string; createdAt: string; decidedAt: string | null; decisionNote: string | null; billingOnly: boolean }
interface Row {
  id: string; siteName: string; guard: string | null; role: string | null; rosteredStart: string; rosteredEnd: string; actualStart: string | null; actualEnd: string | null;
  source: "TIMESHEET" | "CLOCK" | "NONE"; breakMins: number; hours: number; status: ClientApprovalStatus; approvedAt: string | null; approvedBy: string | null;
  canApprove: boolean; canQuery: boolean; autoApproveAt: string | null; queries: Query[];
}
interface Resp { week: string; sunday: string; autoApproveDays: number; rows: Row[]; totals: { shifts: number; hours: number; pending: number; approved: number; queried: number; approvable: number } }

/** Table on a desktop, cards on a phone. */
function useWide() {
  const [wide, setWide] = React.useState(true);
  React.useEffect(() => {
    const m = window.matchMedia("(min-width: 768px)");
    const on = () => setWide(m.matches);
    on();
    m.addEventListener("change", on);
    return () => m.removeEventListener("change", on);
  }, []);
  return wide;
}

const addDays = (ymd: string, n: number) => new Date(Date.parse(`${ymd}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

export default function ClientTimesheets() {
  const f = useFormat();
  const act = useAct();
  const qc = useQueryClient();
  const { data: me } = useClientMe();
  const [week, setWeek] = React.useState<string | null>(null);
  const { data, isLoading, isError, refetch } = useQuery<Resp>({ queryKey: ["client-timesheets", week], queryFn: () => api(`/api/client/timesheets${week ? `?week=${week}` : ""}`) });
  const [approve, setApprove] = React.useState<{ ids: string[] | null; label: string } | null>(null);
  const [name, setName] = React.useState("");
  const [adjust, setAdjust] = React.useState<Row | null>(null);
  const refresh = () => { qc.invalidateQueries({ queryKey: ["client-timesheets"] }); qc.invalidateQueries({ queryKey: ["client-overview"] }); };
  const shown = data?.week ?? week;
  const wideScreen = useWide();
  const actions = (r: Row) => (
    <span className="inline-flex flex-wrap gap-1">
      {r.canApprove && <Button size="sm" variant="outline" onClick={() => { setName(me?.name ?? ""); setApprove({ ids: [r.id], label: `${r.siteName} on ${f.day(r.rosteredStart)}` }); }}><Check /> Approve</Button>}
      {r.canQuery && <Button size="sm" variant="ghost" onClick={() => setAdjust(r)}><PencilLine /> Request adjustment</Button>}
    </span>
  );
  const queryList = (r: Row) => (
    <ul className="space-y-1.5">
      {r.queries.map((q) => (
        <li key={q.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px]" data-testid="ts-query" data-status={q.status}>
          <QueryBadge status={q.status} billingOnly={q.billingOnly} />
          <span className="num">You asked for {f.time(q.proposedStart)}–{f.time(q.proposedEnd)}, {q.proposedBreakMins ?? r.breakMins} min break</span>
          <span className="text-muted-foreground">&ldquo;{q.reason}&rdquo; · {q.createdBy}, {f.date(q.createdAt)}</span>
          {q.decisionNote && <span>Our answer: {q.decisionNote}</span>}
          {q.status === "OPEN" && (
            <Button size="sm" variant="ghost" className="h-7" onClick={async () => { if (await act(() => api(`/api/client/timesheets/queries/${q.id}`, { method: "POST", body: JSON.stringify({ action: "withdraw" }) }), "Request withdrawn")) refresh(); }}>Withdraw</Button>
          )}
        </li>
      ))}
    </ul>
  );

  return (
    <>
      <PortalHeading
        title="Timesheets"
        description="Shifts worked at your locations, week by week. Check the hours and approve them, or ask us to adjust a shift's hours if they're not right."
        action={
          <div className="flex items-center gap-1">
            <Button variant="outline" size="sm" aria-label="Previous week" disabled={!shown} onClick={() => shown && setWeek(addDays(shown, -7))}><ChevronLeft /></Button>
            <input type="date" aria-label="Week of" className="num h-9 rounded-md border bg-background px-2 text-[13px]" value={shown ?? ""} onChange={(e) => e.target.value && setWeek(e.target.value)} />
            <Button variant="outline" size="sm" aria-label="Next week" disabled={!shown} onClick={() => shown && setWeek(addDays(shown, 7))}><ChevronRight /></Button>
          </div>
        }
      />
      {isError ? <ErrorState onRetry={() => refetch()} /> : isLoading || !data ? <Skeleton rows={8} /> : (
        <>
          <p className="mb-3 text-[13px] text-muted-foreground" data-testid="ts-week">Week of {f.ymd(data.week)} to {f.ymd(data.sunday)}{data.autoApproveDays > 0 ? `. Shifts you haven't approved or queried are approved automatically ${data.autoApproveDays} day${data.autoApproveDays === 1 ? "" : "s"} after the week ends.` : "."}</p>
          <StatGrid>
            <Stat label="Shifts worked" value={<span className="num">{data.totals.shifts}</span>} sub={hrs(data.totals.hours)} />
            <Stat label="Waiting for you" value={<span className="num" data-testid="ts-pending">{data.totals.pending}</span>} tone={data.totals.pending ? "text-warning" : undefined} />
            <Stat label="Approved" value={<span className="num" data-testid="ts-approved">{data.totals.approved}</span>} />
            <Stat label="Adjustment requested" value={<span className="num">{data.totals.queried}</span>} />
          </StatGrid>
          {data.rows.length === 0 ? <Empty>No worked shifts at your locations this week.</Empty> : (
            <>
              <div className="mb-3 flex flex-wrap items-center gap-2">
                <Button disabled={!data.totals.approvable} onClick={() => { setName(me?.name ?? ""); setApprove({ ids: null, label: `all ${data.totals.approvable} shift${data.totals.approvable === 1 ? "" : "s"} waiting this week` }); }} data-testid="ts-approve-all"><Check /> Approve all ({data.totals.approvable})</Button>
                <span className="text-[12px] text-muted-foreground">Only finished shifts waiting for approval are included; shifts you&apos;ve asked us to adjust are left out.</span>
              </div>
              {!wideScreen ? (
                <ul className="space-y-3">
                  {data.rows.map((r) => (
                    <li key={r.id} className="space-y-2 rounded-lg border bg-card p-3 text-[13px]" data-testid="ts-row" data-shift={r.id} data-status={r.status}>
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0"><div className="font-medium">{f.day(r.rosteredStart)} · {r.siteName}</div><div className="text-muted-foreground">{r.guard ?? "—"}</div></div>
                        <ApprovalBadge status={r.status} />
                      </div>
                      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5">
                        <dt className="text-muted-foreground">Rostered</dt><dd className="num">{f.time(r.rosteredStart)}–{f.time(r.rosteredEnd)}</dd>
                        <dt className="text-muted-foreground">Actual</dt><dd className="num" data-testid="ts-actual">{f.time(r.actualStart)}–{f.time(r.actualEnd)}{r.source === "CLOCK" && <span className="ml-1 text-[12px] text-muted-foreground">clocked</span>}</dd>
                        <dt className="text-muted-foreground">Hours</dt><dd className="num">{r.hours.toFixed(2)} <span className="text-muted-foreground">({r.breakMins} min break)</span></dd>
                      </dl>
                      {r.approvedAt && <div className="text-[12px] text-muted-foreground">Approved by {r.approvedBy ?? "automatic approval"}, {f.date(r.approvedAt)}</div>}
                      {r.queries.length > 0 && <div className="border-t border-dashed pt-2">{queryList(r)}</div>}
                      {(r.canApprove || r.canQuery) && <div>{actions(r)}</div>}
                    </li>
                  ))}
                </ul>
              ) : (
              <div className="overflow-x-auto rounded-lg border bg-card">
                <table className="w-full min-w-[860px] text-[13px]">
                  <thead className="bg-muted/50 text-left text-[12px] text-muted-foreground">
                    <tr><th className="h-9 px-3 font-medium">Date</th><th className="px-3 font-medium">Location</th><th className="px-3 font-medium">Guard</th><th className="px-3 font-medium">Rostered</th><th className="px-3 font-medium">Actual</th><th className="px-3 text-right font-medium">Break</th><th className="px-3 text-right font-medium">Hours</th><th className="px-3 font-medium">Status</th><th className="px-3" /></tr>
                  </thead>
                  <tbody>
                    {data.rows.map((r) => (
                      <React.Fragment key={r.id}>
                        <tr className="h-11 border-t" data-testid="ts-row" data-shift={r.id} data-status={r.status}>
                          <td className="px-3">{f.day(r.rosteredStart)}</td>
                          <td className="px-3 font-medium">{r.siteName}</td>
                          <td className="px-3">{r.guard ?? "—"}</td>
                          <td className="num px-3 text-muted-foreground">{f.time(r.rosteredStart)}–{f.time(r.rosteredEnd)}</td>
                          <td className="num px-3" data-testid="ts-actual">{f.time(r.actualStart)}–{f.time(r.actualEnd)}{r.source === "CLOCK" && <span className="ml-1 text-[12px] text-muted-foreground">clocked</span>}</td>
                          <td className="num px-3 text-right">{r.breakMins} min</td>
                          <td className="num px-3 text-right">{r.hours.toFixed(2)}</td>
                          <td className="px-3">
                            <ApprovalBadge status={r.status} />
                            {r.approvedAt && <div className="text-[12px] text-muted-foreground">{r.approvedBy ? `${r.approvedBy}, ` : ""}{f.date(r.approvedAt)}</div>}
                          </td>
                          <td className="px-3 text-right">
                            {actions(r)}
                          </td>
                        </tr>
                        {r.queries.length > 0 && (
                          <tr className="border-t border-dashed bg-muted/20">
                            <td colSpan={9} className="px-3 py-2">
                              {queryList(r)}
                            </td>
                          </tr>
                        )}
                      </React.Fragment>
                    ))}
                  </tbody>
                </table>
              </div>
              )}
            </>
          )}
        </>
      )}

      <Dialog open={Boolean(approve)} onOpenChange={(v) => { if (!v) setApprove(null); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Approve {approve?.label}</DialogTitle>
            <DialogDescription>You&apos;re confirming the guard hours shown are correct. Type your name to sign the approval; it&apos;s recorded with the date and time.</DialogDescription>
          </DialogHeader>
          <form id="approve-form" className="space-y-1.5" onSubmit={async (e) => {
            e.preventDefault();
            if (!approve || !data) return;
            const body = approve.ids ? { shiftIds: approve.ids, name } : { week: data.week, name };
            if (await act(() => api(`/api/client/timesheets/approve`, { method: "POST", body: JSON.stringify(body) }), "Approved")) {
              setApprove(null);
              refresh();
            }
          }}>
            <Label htmlFor="approve-name">Your name</Label>
            <Input id="approve-name" required minLength={2} maxLength={80} value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" />
          </form>
          <DialogFooter>
            <Button variant="outline" onClick={() => setApprove(null)}>Cancel</Button>
            <Button type="submit" form="approve-form" disabled={name.trim().length < 2}>Approve</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AdjustDialog row={adjust} tz={f.timeZone} onClose={() => setAdjust(null)} onDone={() => { setAdjust(null); refresh(); }} />
    </>
  );
}

function AdjustDialog({ row, tz, onClose, onDone }: { row: Row | null; tz: string; onClose: () => void; onDone: () => void }) {
  const act = useAct();
  const local = (iso: string | null) => (iso ? formatInTimeZone(new Date(iso), tz, "yyyy-MM-dd'T'HH:mm") : "");
  const [start, setStart] = React.useState("");
  const [end, setEnd] = React.useState("");
  const [breakMins, setBreakMins] = React.useState("0");
  const [reason, setReason] = React.useState("");
  React.useEffect(() => {
    if (!row) return;
    setStart(local(row.actualStart ?? row.rosteredStart));
    setEnd(local(row.actualEnd ?? row.rosteredEnd));
    setBreakMins(String(row.breakMins));
    setReason("");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [row?.id]);
  return (
    <Dialog open={Boolean(row)} onOpenChange={(v) => { if (!v) onClose(); }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Request an adjustment</DialogTitle>
          <DialogDescription>{row ? `${row.siteName}, ${row.guard ?? "guard"}. ` : ""}Enter the hours you believe were worked and why. We&apos;ll review the guard&apos;s clock record and get back to you here.</DialogDescription>
        </DialogHeader>
        <form id="adjust-form" className="space-y-3" onSubmit={async (e) => {
          e.preventDefault();
          if (!row) return;
          const body = { shiftId: row.id, start, end, breakMins: Number(breakMins), reason };
          if (await act(() => api(`/api/client/timesheets/queries`, { method: "POST", body: JSON.stringify(body) }), "Adjustment requested", "We'll answer here.")) onDone();
        }}>
          <DateTimeRange idPrefix="adj" start={start} end={end} onChange={(a, b) => { setStart(a); setEnd(b); }} labels={{ date: "Date", start: "Start", end: "Finish" }} step={5} />
          <div className="space-y-1">
            <Label htmlFor="adj-break">Unpaid break (minutes)</Label>
            <Input id="adj-break" type="number" min={0} max={600} inputMode="numeric" value={breakMins} onChange={(e) => setBreakMins(e.target.value)} className="w-32" />
          </div>
          <div className="space-y-1">
            <Label htmlFor="adj-reason">Why should the hours change?</Label>
            <Textarea id="adj-reason" rows={3} required minLength={5} maxLength={1000} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. The guard left at 4 pm when the store closed early." />
          </div>
        </form>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button type="submit" form="adjust-form" disabled={!start || !end || reason.trim().length < 5}>Send request</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
