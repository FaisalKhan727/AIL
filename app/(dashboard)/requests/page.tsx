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
import { fmtInTz } from "@/lib/date";
import { LEAVE_LABEL } from "@/lib/scheduling/self-service";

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
interface Resp { claims: Claim[]; swaps: Swap[]; leave: Leave[] }
type TabKey = "claims" | "swaps" | "leave";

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
  const { data, isLoading, isError, refetch } = useQuery<Resp>({ queryKey: ["requests"], queryFn: () => api(`/api/requests`), refetchInterval: 30_000 });
  const [tab, setTab] = React.useState<TabKey>("claims");
  const [busy, setBusy] = React.useState<string | null>(null);
  const [leaveDlg, setLeaveDlg] = React.useState<Leave | null>(null);
  const [openShifts, setOpenShifts] = React.useState(true);

  // Land on the first tab with something in it.
  const landed = React.useRef(false);
  React.useEffect(() => {
    if (!data || landed.current) return;
    landed.current = true;
    if (!data.claims.length) setTab(data.swaps.some((s) => s.status === "ACCEPTED") || (data.swaps.length && !data.leave.length) ? "swaps" : data.leave.length ? "leave" : "claims");
  }, [data]);

  async function decide(kind: TabKey, id: string, action: "approve" | "decline", extra: Record<string, unknown> = {}, ok?: string) {
    setBusy(`${kind}:${id}`);
    const done = await act(() => api(`/api/requests/${kind}/${id}`, { method: "POST", body: JSON.stringify({ action, ...extra }) }), ok ?? (action === "approve" ? "Approved" : "Declined"));
    setBusy(null);
    qc.invalidateQueries({ queryKey: ["requests"] });
    qc.invalidateQueries({ queryKey: ["dashboard"] });
    return done;
  }

  const pendingSwaps = data?.swaps.filter((s) => s.status === "ACCEPTED").length ?? 0;
  const isBusy = (k: TabKey, id: string) => busy === `${k}:${id}`;

  return (
    <>
      <PageHeader
        title="Requests"
        description="Open-shift claims, shift swaps and leave from the staff app. Each decision is texted to the people involved."
        actions={<Button variant="outline" asChild><Link href="/settings">Approval settings</Link></Button>}
      />
      <Tabs<TabKey>
        value={tab}
        onChange={setTab}
        tabs={[
          { key: "claims", label: "Open shift claims", count: data?.claims.length },
          { key: "swaps", label: "Swaps", count: data ? pendingSwaps : undefined },
          { key: "leave", label: "Leave", count: data?.leave.length },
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
