"use client";
import * as React from "react";
import Link from "next/link";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, Ban, Check, X } from "lucide-react";
import { PageHeader } from "@/components/shell/page-header";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { EmptyState, ErrorState, Skeleton } from "@/components/ui/states";
import { Pill, StatusPill, Tabs, auDate, useAct } from "@/components/ops/kit";
import { api } from "@/lib/fetcher";
import { useToast } from "@/components/ui/toast";
import { fmtInTz } from "@/lib/date";
import { LEAVE_LABEL } from "@/lib/scheduling/self-service";
import { ClientQueriesPanel, useOpenClientQueries } from "@/components/clients/client-queries";

interface ShiftRef { id: string; startAt: string; endAt: string; site: { name: string } }
interface ConflictRef { severity: "block" | "warn"; message: string }
interface Claim { id: string; guardId: string; guardName: string; requestedAt: string; shift: ShiftRef; conflicts: ConflictRef[] }
interface Swap {
  id: string; status: "REQUESTED" | "ACCEPTED"; reason: string | null; createdAt: string; acceptedAt: string | null;
  fromGuardId: string; fromName: string; toGuardId: string | null; toName: string | null; stillAssigned: boolean;
  shift: ShiftRef; conflicts: ConflictRef[];
}
interface Leave {
  id: string; guardId: string; guardName: string; type: string; note: string | null; createdAt: string;
  startDate: string; endDate: string; days: number;
  shifts: (ShiftRef & { status: string; canOpen: boolean })[];
}
interface Adjustment {
  id: string; guardId: string; guardName: string; reason: string; createdAt: string; locked: boolean;
  proposedStart: string | null; proposedEnd: string | null; proposedBreakMins: number | null;
  shift: ShiftRef & { clockInAt: string | null; clockOutAt: string | null; clockInMethod: string | null; workedStart: string | null; workedEnd: string | null; breakMins: number };
}
interface Resp { claims: Claim[]; swaps: Swap[]; leave: Leave[]; adjustments: Adjustment[] }
type TabKey = "claims" | "swaps" | "leave" | "adjustments" | "cover" | "client";
interface Ranked { guardId: string; name: string; score: number; reasons: string[]; warnings: string[] }
interface CoverShift {
  id: string; rosterId: string; startAt: string; endAt: string; siteName: string; state: "DECLINED" | "OPEN";
  from: string | null; reason: string | null; since: string | null; offers: { name: string; status: string }[]; ranked: Ranked[]; noneReason: string | null;
}
interface CoverResp { mode: "manual" | "offer"; offerCount: number; shifts: CoverShift[] }

const when = (s: ShiftRef) => `${fmtInTz(s.startAt, "EEE d MMM")} · ${fmtInTz(s.startAt, "HH:mm")}–${fmtInTz(s.endAt, "HH:mm")}`;

function Conflicts({ list }: { list: ConflictRef[] }) {
  if (!list.length) return <p className="text-xs text-success">No conflicts.</p>;
  return (
    <ul className="space-y-1">
      {list.map((c) => (
        <li key={c.message} className={`flex items-start gap-1.5 text-xs ${c.severity === "block" ? "text-destructive" : "text-warning"}`}>
          {c.severity === "block" ? <Ban className="mt-0.5 h-3.5 w-3.5 shrink-0" /> : <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />}
          <span>{c.message}</span>
        </li>
      ))}
    </ul>
  );
}

function Row({ title, sub, children, actions }: { title: React.ReactNode; sub: React.ReactNode; children?: React.ReactNode; actions: React.ReactNode }) {
  return (
    <li className="flex flex-col gap-3 p-4 sm:flex-row sm:items-start sm:justify-between">
      <div className="min-w-0 space-y-1.5">
        <div className="text-[14px] font-medium">{title}</div>
        <div className="text-[13px] text-muted-foreground">{sub}</div>
        {children}
      </div>
      <div className="flex shrink-0 gap-2">{actions}</div>
    </li>
  );
}

export default function RequestsPage() {
  const qc = useQueryClient();
  const act = useAct();
  const { toast } = useToast();
  const { data, isLoading, isError, refetch } = useQuery<Resp>({ queryKey: ["requests"], queryFn: () => api(`/api/requests`), refetchInterval: 30_000 });
  const [tab, setTab] = React.useState<TabKey>("claims");
  const [busy, setBusy] = React.useState<string | null>(null);
  const cover = useQuery<CoverResp>({ queryKey: ["cover"], queryFn: () => api(`/api/cover`), refetchInterval: 60_000 });
  const coverAct = async (id: string, body: Record<string, unknown>, ok: string) => {
    setBusy(`cover:${id}`);
    let res: { offeredTo?: string[] } = {};
    const done = await act(async () => { res = await api(`/api/shifts/${id}/cover`, { method: "POST", body: JSON.stringify(body) }); }, ok);
    setBusy(null);
    if (done && res.offeredTo?.length) toast({ title: `Offered to ${res.offeredTo.join(", ")}`, description: "The first to accept gets it.", variant: "success" });
    qc.invalidateQueries({ queryKey: ["cover"] }); qc.invalidateQueries({ queryKey: ["dashboard"] });
  };
  const [leaveDlg, setLeaveDlg] = React.useState<Leave | null>(null);
  const [openShifts, setOpenShifts] = React.useState(true);

  // Land on the first tab with something in it.
  const landed = React.useRef(false);
  React.useEffect(() => {
    if (!data || landed.current) return;
    landed.current = true;
    if (window.location.search.includes("tab=client")) return setTab("client");
    if (!data.claims.length) setTab(data.swaps.some((s) => s.status === "ACCEPTED") || (data.swaps.length && !data.leave.length) ? "swaps" : data.leave.length ? "leave" : data.adjustments.length ? "adjustments" : "claims");
  }, [data]);

  async function decide(kind: TabKey, id: string, action: "approve" | "decline", extra: Record<string, unknown> = {}, ok?: string) {
    setBusy(`${kind}:${id}`);
    const done = await act(() => api(`/api/requests/${kind}/${id}`, { method: "POST", body: JSON.stringify({ action, ...extra }) }), ok ?? (action === "approve" ? "Approved" : "Declined"));
    setBusy(null);
    qc.invalidateQueries({ queryKey: ["requests"] });
    qc.invalidateQueries({ queryKey: ["dashboard"] });
    return done;
  }

  const clientQueries = useOpenClientQueries();
  const pendingSwaps = data?.swaps.filter((s) => s.status === "ACCEPTED").length ?? 0;
  const isBusy = (k: TabKey, id: string) => busy === `${k}:${id}`;

  return (
    <>
      <PageHeader
        title="Requests"
        description="Open-shift claims, swaps, leave, time corrections, shifts that need cover and clients' hours queries. Each decision is texted or sent to the people involved."
        actions={<Button variant="outline" asChild><Link href="/settings">Approval settings</Link></Button>}
      />
      <Tabs<TabKey>
        value={tab}
        onChange={setTab}
        tabs={[
          { key: "claims", label: "Open shift claims", count: data?.claims.length },
          { key: "swaps", label: "Swaps", count: data ? pendingSwaps : undefined },
          { key: "leave", label: "Leave", count: data?.leave.length },
          { key: "adjustments", label: "Time corrections", count: data?.adjustments.length },
          { key: "cover", label: "Cover needed", count: cover.data?.shifts.length },
          { key: "client", label: "Client queries", count: clientQueries.data?.queries.length },
        ]}
      />

      {isError ? <ErrorState onRetry={() => refetch()} /> : isLoading || !data ? <Skeleton rows={4} /> : (
        <>
          {tab === "claims" && (data.claims.length === 0 ? (
            <EmptyState title="No claims waiting">
              When &ldquo;Open shift claims need manager approval&rdquo; is on in Settings, staff requests to take an open shift wait here.
            </EmptyState>
          ) : (
            <ul className="divide-y rounded-lg border bg-card">
              {data.claims.map((c) => {
                const blocked = c.conflicts.some((x) => x.severity === "block");
                return (
                  <Row
                    key={c.id}
                    title={<>{c.guardName} wants {c.shift.site.name}</>}
                    sub={<>{when(c.shift)} · asked {fmtInTz(c.requestedAt, "d MMM HH:mm")}</>}
                    actions={<>
                      <Button size="sm" variant="outline" disabled={isBusy("claims", c.id)} onClick={() => decide("claims", c.id, "decline")}><X /> Decline</Button>
                      <Button size="sm" disabled={blocked || isBusy("claims", c.id)} title={blocked ? "Resolve the blocking conflict first" : undefined} onClick={() => decide("claims", c.id, "approve", {}, `${c.guardName} is on the shift`)}><Check /> Approve</Button>
                    </>}
                  >
                    <Conflicts list={c.conflicts} />
                  </Row>
                );
              })}
            </ul>
          ))}

          {tab === "swaps" && (data.swaps.length === 0 ? (
            <EmptyState title="No swaps in progress">Staff can ask to swap a confirmed shift from the app. Once a colleague accepts, it needs your approval here.</EmptyState>
          ) : (
            <ul className="divide-y rounded-lg border bg-card">
              {data.swaps.map((s) => {
                const blocked = s.conflicts.some((x) => x.severity === "block");
                const ready = s.status === "ACCEPTED" && s.stillAssigned;
                return (
                  <Row
                    key={s.id}
                    title={<>{s.fromName} → {s.toName ?? <span className="text-muted-foreground">anyone</span>} <StatusPill status={s.status === "REQUESTED" ? "PENDING" : "ACCEPTED"} className="ml-1.5 align-middle" /></>}
                    sub={<>{s.shift.site.name} · {when(s.shift)}{s.reason ? ` · “${s.reason}”` : ""}</>}
                    actions={<>
                      <Button size="sm" variant="outline" disabled={isBusy("swaps", s.id)} onClick={() => decide("swaps", s.id, "decline")}><X /> Decline</Button>
                      <Button size="sm" disabled={!ready || blocked || isBusy("swaps", s.id)} title={!ready ? "Waiting for a colleague to accept" : blocked ? "Resolve the blocking conflict first" : undefined} onClick={() => decide("swaps", s.id, "approve", {}, `Shift moved to ${s.toName}`)}><Check /> Approve</Button>
                    </>}
                  >
                    {s.status === "REQUESTED" ? <p className="text-xs text-muted-foreground">Waiting for {s.toName ?? "a colleague"} to accept.</p> : <Conflicts list={s.conflicts} />}
                    {!s.stillAssigned && <Pill tone="amber">The shift has been reassigned since this was asked</Pill>}
                  </Row>
                );
              })}
            </ul>
          ))}

          {tab === "leave" && (data.leave.length === 0 ? (
            <EmptyState title="No leave requests waiting">Leave requested in the staff app shows here for approval.</EmptyState>
          ) : (
            <ul className="divide-y rounded-lg border bg-card">
              {data.leave.map((l) => (
                <Row
                  key={l.id}
                  title={<>{l.guardName} · {LEAVE_LABEL[l.type] ?? l.type}</>}
                  sub={<>{l.startDate === l.endDate ? auDate(l.startDate) : `${auDate(l.startDate)} – ${auDate(l.endDate)}`} · {l.days} day{l.days === 1 ? "" : "s"}{l.note ? ` · “${l.note}”` : ""}</>}
                  actions={<>
                    <Button size="sm" variant="outline" disabled={isBusy("leave", l.id)} onClick={() => decide("leave", l.id, "decline")}><X /> Decline</Button>
                    <Button size="sm" disabled={isBusy("leave", l.id)} onClick={() => { setOpenShifts(true); setLeaveDlg(l); }}><Check /> Approve…</Button>
                  </>}
                >
                  {l.shifts.length > 0 ? (
                    <div className="text-xs text-warning">
                      <div className="flex items-center gap-1.5"><AlertTriangle className="h-3.5 w-3.5" /> Rostered on {l.shifts.length} shift{l.shifts.length === 1 ? "" : "s"} in this period:</div>
                      <ul className="ml-5 mt-1 list-disc text-muted-foreground">{l.shifts.map((s) => <li key={s.id}>{s.site.name} · {when(s)}</li>)}</ul>
                    </div>
                  ) : <p className="text-xs text-success">No shifts rostered in this period.</p>}
                </Row>
              ))}
            </ul>
          ))}
          {tab === "cover" && (!cover.data ? <Skeleton rows={3} /> : cover.data.shifts.length === 0 ? (
            <EmptyState title="Nothing needs cover">
              When someone declines a shift, or you release a shift because they can&apos;t make it (from the shift on the schedule), it shows here with the best replacements ranked.
              {cover.data.mode === "offer" ? ` Declined shifts are offered to the best ${cover.data.offerCount} automatically.` : " Settings can offer declined shifts to the best replacements automatically."}
            </EmptyState>
          ) : (
            <ul className="divide-y rounded-lg border bg-card">
              {cover.data.shifts.map((c) => (
                <Row
                  key={c.id}
                  title={<>{c.siteName} · {when({ id: c.id, startAt: c.startAt, endAt: c.endAt, site: { name: c.siteName } })} <Pill tone={c.state === "DECLINED" ? "red" : "amber"} className="ml-1.5 align-middle">{c.state === "DECLINED" ? "Declined" : "Open for cover"}</Pill></>}
                  sub={<>{c.from ? `${c.from}: ` : ""}{c.reason ?? "No reason given"}{c.since ? ` · ${fmtInTz(c.since, "d MMM HH:mm")}` : ""}{c.offers.length ? ` · offered to ${c.offers.map((o) => o.name + (o.status === "CLAIMED" ? " (claimed)" : "")).join(", ")}` : ""}</>}
                  actions={<>
                    <Button size="sm" variant="outline" asChild><Link href={`/rosters/${c.rosterId}`}>Schedule</Link></Button>
                    <Button size="sm" variant="outline" disabled={!c.ranked.length || busy === `cover:${c.id}`} onClick={() => coverAct(c.id, { action: "offer", count: cover.data!.offerCount }, "Offers sent")}>Offer to top {Math.min(cover.data.offerCount, c.ranked.length || cover.data.offerCount)}</Button>
                  </>}
                >
                  {c.ranked.length === 0 ? <p className="text-xs text-destructive">{c.noneReason ?? "No one can cover it."}</p> : (
                    <ol className="space-y-1.5">
                      {c.ranked.map((r, i) => (
                        <li key={r.guardId} className="flex flex-wrap items-center gap-2 text-[13px]">
                          <span className="num w-4 text-muted-foreground">{i + 1}</span>
                          <span className="font-medium">{r.name}</span>
                          {i === 0 && <span className="text-xs text-muted-foreground">{r.reasons.join(" · ")}</span>}
                          {r.warnings.length > 0 && <span className="text-xs text-warning">{r.warnings.join(" ")}</span>}
                          <Button size="sm" variant={i === 0 ? "default" : "ghost"} className="ml-auto h-7" disabled={busy === `cover:${c.id}`} onClick={() => coverAct(c.id, { action: "assign", guardId: r.guardId }, `${r.name} is covering`)}><Check /> Assign</Button>
                        </li>
                      ))}
                    </ol>
                  )}
                </Row>
              ))}
            </ul>
          ))}

          {tab === "client" && <ClientQueriesPanel />}

          {tab === "adjustments" && (data.adjustments.length === 0 ? (
            <EmptyState title="No time corrections waiting">When someone forgets to clock in or out, or records the wrong time, they can ask for a correction in the staff app. The original clock record is kept either way.</EmptyState>
          ) : (
            <ul className="divide-y rounded-lg border bg-card">
              {data.adjustments.map((a) => {
                const t = (v: string | null) => (v ? fmtInTz(v, "HH:mm") : "—");
                const curStart = a.shift.workedStart ?? a.shift.clockInAt;
                const curEnd = a.shift.workedEnd ?? a.shift.clockOutAt;
                return (
                  <Row
                    key={a.id}
                    title={<>{a.guardName} · {a.shift.site.name}</>}
                    sub={<>{when(a.shift)} rostered · asked {fmtInTz(a.createdAt, "d MMM HH:mm")}</>}
                    actions={<>
                      <Button size="sm" variant="outline" disabled={isBusy("adjustments", a.id)} onClick={() => { const note = window.prompt("Reason for declining (texted to them, optional)") ?? undefined; decide("adjustments", a.id, "decline", note ? { note } : {}); }}><X /> Decline</Button>
                      <Button size="sm" disabled={a.locked || isBusy("adjustments", a.id)} title={a.locked ? "Already paid or invoiced" : undefined} onClick={() => decide("adjustments", a.id, "approve", {}, "Timesheet corrected")}><Check /> Approve</Button>
                    </>}
                  >
                    <div className="overflow-x-auto">
                      <table className="text-[12px]">
                        <thead className="text-muted-foreground"><tr><th className="pr-4 text-left font-medium"></th><th className="pr-4 text-left font-medium">Start</th><th className="pr-4 text-left font-medium">Finish</th><th className="text-left font-medium">Break</th></tr></thead>
                        <tbody className="num">
                          <tr><td className="pr-4 text-muted-foreground">Clock record{a.shift.clockInMethod ? ` (${a.shift.clockInMethod.toLowerCase()})` : ""}</td><td className="pr-4">{t(a.shift.clockInAt)}</td><td className="pr-4">{t(a.shift.clockOutAt)}</td><td></td></tr>
                          <tr><td className="pr-4 text-muted-foreground">Timesheet now</td><td className="pr-4">{t(curStart)}</td><td className="pr-4">{t(curEnd)}</td><td>{a.shift.breakMins} min</td></tr>
                          <tr className="font-medium"><td className="pr-4">Requested</td><td className="pr-4">{a.proposedStart ? t(a.proposedStart) : "no change"}</td><td className="pr-4">{a.proposedEnd ? t(a.proposedEnd) : "no change"}</td><td>{a.proposedBreakMins != null ? `${a.proposedBreakMins} min` : "no change"}</td></tr>
                        </tbody>
                      </table>
                    </div>
                    <p className="text-xs">&ldquo;{a.reason}&rdquo;</p>
                    {a.locked && <Pill tone="amber">Already paid or invoiced: correct it in the next pay run instead</Pill>}
                  </Row>
                );
              })}
            </ul>
          ))}
        </>
      )}

      <Dialog open={Boolean(leaveDlg)} onOpenChange={(v) => { if (!v) setLeaveDlg(null); }}>
        <DialogContent>
          {leaveDlg && (
            <>
              <DialogHeader>
                <DialogTitle>Approve leave for {leaveDlg.guardName}?</DialogTitle>
                <DialogDescription>
                  {LEAVE_LABEL[leaveDlg.type] ?? leaveDlg.type}, {leaveDlg.startDate === leaveDlg.endDate ? auDate(leaveDlg.startDate) : `${auDate(leaveDlg.startDate)} to ${auDate(leaveDlg.endDate)}`}. Once approved they can&apos;t be rostered on these days.
                </DialogDescription>
              </DialogHeader>
              {leaveDlg.shifts.some((s) => s.canOpen) ? (
                <label className="flex items-start gap-3 rounded-md border p-3 text-sm">
                  <input type="checkbox" className="mt-1" checked={openShifts} onChange={(e) => setOpenShifts(e.target.checked)} />
                  <span>
                    <span className="font-medium">Make their {leaveDlg.shifts.filter((s) => s.canOpen).length} rostered shift{leaveDlg.shifts.filter((s) => s.canOpen).length === 1 ? "" : "s"} in this period open shifts</span>
                    <span className="block text-xs text-muted-foreground">They&apos;re taken off these shifts so someone else can pick them up. Leave unticked to sort them out on the schedule yourself.</span>
                  </span>
                </label>
              ) : <p className="text-sm text-muted-foreground">They have no upcoming shifts in this period.</p>}
              <DialogFooter>
                <Button variant="outline" onClick={() => setLeaveDlg(null)}>Cancel</Button>
                <Button
                  disabled={isBusy("leave", leaveDlg.id)}
                  onClick={async () => {
                    const withOpen = openShifts && leaveDlg.shifts.some((s) => s.canOpen);
                    if (await decide("leave", leaveDlg.id, "approve", { openShifts: withOpen }, withOpen ? "Leave approved and shifts opened" : "Leave approved")) setLeaveDlg(null);
                  }}
                >
                  Approve leave
                </Button>
              </DialogFooter>
            </>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}
