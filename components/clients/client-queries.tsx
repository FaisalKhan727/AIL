"use client";
// Clients' requests to adjust the hours on worked shifts (client portal →
// Timesheets). Shown on Requests → Client queries and on a client's Hours
// queries dialog: the clock record, the timesheet now and the client's
// proposal side by side, with accept / accept for billing only / decline.
import * as React from "react";
import Link from "next/link";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { EmptyState, ErrorState, Skeleton } from "@/components/ui/states";
import { Pill, useAct, type Tone } from "@/components/ops/kit";
import { api } from "@/lib/fetcher";
import { fmtInTz } from "@/lib/date";

interface Q {
  id: string; clientId: string; clientName: string; status: string; billingOnly: boolean; reason: string; createdByName: string; createdAt: string;
  proposedStart: string | null; proposedEnd: string | null; proposedBreakMins: number | null; decidedBy: string | null; decidedAt: string | null; decisionNote: string | null;
  mode: "TIMESHEET" | "BILLING_ONLY" | "LOCKED";
  shift: {
    id: string; startAt: string; endAt: string; clockInAt: string | null; clockOutAt: string | null; clockInMethod: string | null; workedStart: string | null; workedEnd: string | null;
    breakMins: number; tsStatus: string; inPayRun: boolean; invoice: { id: string; label: string; status: string } | null; siteName: string; guardName: string | null;
  };
}

const STATUS: Record<string, { label: string; tone: Tone }> = {
  OPEN: { label: "Open", tone: "amber" }, ACCEPTED: { label: "Accepted", tone: "green" }, DECLINED: { label: "Declined", tone: "grey" }, WITHDRAWN: { label: "Withdrawn", tone: "grey" },
};

/** Open client hours queries, for the Requests tab count. */
export function useOpenClientQueries() {
  return useQuery<{ queries: Q[] }>({ queryKey: ["client-queries", "open", null], queryFn: () => api(`/api/client-queries`), refetchInterval: 60_000 });
}

export function ClientQueriesPanel({ clientId, showAll = false }: { clientId?: string; showAll?: boolean }) {
  const key = ["client-queries", showAll ? "all" : "open", clientId ?? null];
  const params = new URLSearchParams({ ...(showAll ? { status: "all" } : {}), ...(clientId ? { clientId } : {}) }).toString();
  const { data, isLoading, isError, refetch } = useQuery<{ queries: Q[] }>({ queryKey: key, queryFn: () => api(`/api/client-queries${params ? `?${params}` : ""}`), refetchInterval: 60_000 });
  const [decline, setDecline] = React.useState<Q | null>(null);
  if (isError) return <ErrorState onRetry={() => refetch()} />;
  if (isLoading || !data) return <Skeleton rows={3} />;
  if (!data.queries.length) {
    return <EmptyState title={showAll ? "No hours queries from this client" : "No client queries waiting"}>When a client thinks the hours on a worked shift are wrong, they can ask for an adjustment from the Timesheets page of the client portal. It shows here with the guard&apos;s clock record.</EmptyState>;
  }
  return (
    <>
      <ul className="divide-y rounded-lg border bg-card">
        {data.queries.map((q) => <QueryRow key={q.id} q={q} onDecline={() => setDecline(q)} />)}
      </ul>
      <DeclineDialog q={decline} onClose={() => setDecline(null)} />
    </>
  );
}

function useDecide() {
  const act = useAct();
  const qc = useQueryClient();
  return async (id: string, body: Record<string, unknown>, ok: string, desc?: string) => {
    const done = await act(() => api(`/api/client-queries/${id}`, { method: "POST", body: JSON.stringify(body) }), ok, desc);
    qc.invalidateQueries({ queryKey: ["client-queries"] });
    qc.invalidateQueries({ queryKey: ["dashboard"] });
    return done;
  };
}

function QueryRow({ q, onDecline }: { q: Q; onDecline: () => void }) {
  const decide = useDecide();
  const [busy, setBusy] = React.useState(false);
  const t = (v: string | null) => (v ? fmtInTz(v, "HH:mm") : "—");
  const s = q.shift;
  const curStart = s.workedStart ?? s.clockInAt;
  const curEnd = s.workedEnd ?? s.clockOutAt;
  const st = STATUS[q.status] ?? STATUS.OPEN;
  const run = async (body: Record<string, unknown>, ok: string, desc?: string) => { setBusy(true); await decide(q.id, body, ok, desc); setBusy(false); };
  return (
    <li className="flex flex-col gap-3 p-4 sm:flex-row sm:items-start sm:justify-between" data-testid="client-query" data-id={q.id}>
      <div className="min-w-0 space-y-1.5">
        <div className="text-[14px] font-medium">{q.clientName} · {s.siteName}{s.guardName ? <span className="text-muted-foreground"> · {s.guardName}</span> : null}</div>
        <div className="text-[13px] text-muted-foreground">{fmtInTz(s.startAt, "EEE d MMM")} · rostered {t(s.startAt)}–{t(s.endAt)} · raised by {q.createdByName} {fmtInTz(q.createdAt, "d MMM HH:mm")}</div>
        <div className="overflow-x-auto">
          <table className="text-[12px]">
            <thead className="text-muted-foreground"><tr><th className="pr-4 text-left font-medium"></th><th className="pr-4 text-left font-medium">Start</th><th className="pr-4 text-left font-medium">Finish</th><th className="text-left font-medium">Break</th></tr></thead>
            <tbody className="num">
              <tr><td className="pr-4 text-muted-foreground">Clock record{s.clockInMethod ? ` (${s.clockInMethod.toLowerCase()})` : ""}</td><td className="pr-4">{t(s.clockInAt)}</td><td className="pr-4">{t(s.clockOutAt)}</td><td></td></tr>
              <tr><td className="pr-4 text-muted-foreground">Timesheet now{s.tsStatus === "APPROVED" ? " (approved)" : ""}</td><td className="pr-4">{t(curStart)}</td><td className="pr-4">{t(curEnd)}</td><td>{s.breakMins} min</td></tr>
              <tr className="font-medium"><td className="pr-4">Client proposes</td><td className="pr-4">{t(q.proposedStart)}</td><td className="pr-4">{t(q.proposedEnd)}</td><td>{q.proposedBreakMins ?? s.breakMins} min</td></tr>
            </tbody>
          </table>
        </div>
        <p className="text-xs">&ldquo;{q.reason}&rdquo;</p>
        {q.status === "OPEN" && q.mode === "BILLING_ONLY" && <Pill tone="amber">In a pay run: the timesheet can&apos;t change, but you can accept it for billing only</Pill>}
        {q.status === "OPEN" && q.mode === "LOCKED" && (
          <p className="text-xs text-warning">Already billed on {s.invoice ? <Link href={`/invoicing/${s.invoice.id}`} className="underline">{s.invoice.label}</Link> : "an invoice"}. The hours can&apos;t change here: decline with a note and adjust the invoice{s.invoice?.status === "DRAFT" ? ", or remove the shift from the draft first" : " with a credit"}.</p>
        )}
        {q.status !== "OPEN" && <p className="text-xs text-muted-foreground"><Pill tone={st.tone}>{q.billingOnly && q.status === "ACCEPTED" ? "Accepted for billing" : st.label}</Pill> {q.decidedBy ? `by ${q.decidedBy}` : ""}{q.decidedAt ? `, ${fmtInTz(q.decidedAt, "d MMM HH:mm")}` : ""}{q.decisionNote ? ` · “${q.decisionNote}”` : ""}</p>}
      </div>
      {q.status === "OPEN" && (
        <div className="flex shrink-0 flex-wrap gap-2">
          <Button size="sm" variant="outline" disabled={busy} onClick={onDecline}><X /> Decline</Button>
          {q.mode === "TIMESHEET" && <Button size="sm" disabled={busy} onClick={() => run({ action: "accept" }, "Timesheet updated", "The client has been told and asked to approve the new hours.")}><Check /> Accept</Button>}
          {q.mode !== "LOCKED" && <Button size="sm" variant={q.mode === "BILLING_ONLY" ? "default" : "ghost"} disabled={busy} title="Pay stays as it is; the client's invoice uses their hours" onClick={() => run({ action: "accept_billing" }, "Accepted for billing")}>{q.mode === "BILLING_ONLY" ? <Check /> : null} Accept for billing only</Button>}
        </div>
      )}
    </li>
  );
}

function DeclineDialog({ q, onClose }: { q: Q | null; onClose: () => void }) {
  const decide = useDecide();
  const [note, setNote] = React.useState("");
  React.useEffect(() => setNote(""), [q?.id]);
  return (
    <Dialog open={Boolean(q)} onOpenChange={(v) => { if (!v) onClose(); }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Decline the hours query</DialogTitle>
          <DialogDescription>The client sees your note in the portal{q ? ` (${q.clientName}, ${q.shift.siteName})` : ""}. The timesheet stays as it is.</DialogDescription>
        </DialogHeader>
        <Textarea aria-label="Note to the client" rows={3} value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. The guard's clock-out at 16:02 matches the site sign-out sheet." />
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button disabled={note.trim().length < 3} onClick={async () => { if (q && (await decide(q.id, { action: "decline", note }, "Declined"))) onClose(); }}>Decline</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** A client's hours queries (open and decided), from the Clients page. */
export function ClientQueriesDialog({ client, onClose }: { client: { id: string; name: string } | null; onClose: () => void }) {
  return (
    <Dialog open={Boolean(client)} onOpenChange={(v) => { if (!v) onClose(); }}>
      <DialogContent className="sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>Hours queries · {client?.name}</DialogTitle>
          <DialogDescription>Requests from this client to adjust the hours on worked shifts.</DialogDescription>
        </DialogHeader>
        <div className="max-h-[65vh] overflow-y-auto">{client && <ClientQueriesPanel clientId={client.id} showAll />}</div>
        <DialogFooter><Button variant="outline" onClick={onClose}>Done</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
