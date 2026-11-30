"use client";
// Shift swaps in the staff app: ask to swap one of my shifts, see requests
// for me, and follow my own requests.
import * as React from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, ArrowLeftRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { useToast } from "@/components/ui/toast";
import { api } from "@/lib/fetcher";
import { shiftWhen } from "@/components/guard-app/shift-bits";

interface SwapShift { id: string; startAt: string; endAt: string; site: { name: string } }
export interface MySwap { id: string; status: string; reason: string | null; role: "from" | "to"; fromName: string; toName: string | null; shift: SwapShift }
export interface IncomingSwap { id: string; reason: string | null; named: boolean; fromName: string; shift: SwapShift; blocked: string[]; warnings: string[] }
export interface SwapsResp { mine: MySwap[]; incoming: IncomingSwap[] }

export function useSwaps() {
  return useQuery<SwapsResp>({ queryKey: ["m-swaps"], queryFn: () => api(`/api/m/swaps`), refetchInterval: 30_000 });
}

function useRefresh() {
  const qc = useQueryClient();
  return () => {
    qc.invalidateQueries({ queryKey: ["m-swaps"] });
    qc.invalidateQueries({ queryKey: ["m-shifts"] });
    qc.invalidateQueries({ queryKey: ["m-me"] });
  };
}

const STATUS_TEXT: Record<string, string> = {
  REQUESTED: "Waiting for a colleague",
  ACCEPTED: "Waiting for a manager",
  APPROVED: "Approved",
  DECLINED: "Declined",
  CANCELLED: "Cancelled",
};

/** Swap requests for me, and the ones I've made. */
export function SwapInbox() {
  const { data } = useSwaps();
  const { toast } = useToast();
  const refresh = useRefresh();
  const [busy, setBusy] = React.useState<string | null>(null);

  async function act(id: string, action: "accept" | "decline" | "cancel") {
    setBusy(id);
    try {
      await api(`/api/m/swaps/${id}`, { method: "POST", body: JSON.stringify({ action }) });
      toast({
        title: action === "accept" ? "Swap accepted" : action === "decline" ? "Swap declined" : "Swap request cancelled",
        description: action === "accept" ? "A manager will approve it. Until then the shift isn't yours." : undefined,
        variant: "success",
      });
    } catch (e) {
      toast({ title: "Couldn't do that", description: e instanceof Error ? e.message : "", variant: "error" });
    } finally {
      setBusy(null);
      refresh();
    }
  }

  if (!data) return null;
  const active = data.mine.filter((s) => s.status === "REQUESTED" || s.status === "ACCEPTED" || s.status === "APPROVED" || s.status === "DECLINED");
  if (!data.incoming.length && !active.length) return null;

  return (
    <div className="space-y-3">
      {data.incoming.length > 0 && (
        <section>
          <div className="eyebrow mb-2">Swap requests for you</div>
          <ul className="space-y-2">
            {data.incoming.map((s) => (
              <li key={s.id} className="rounded-lg border border-primary/30 bg-card p-3.5" data-testid="swap-incoming">
                <div className="flex items-center gap-2 text-sm font-medium"><ArrowLeftRight className="h-4 w-4 text-cyan" /> {s.fromName} {s.named ? "asked you" : "is looking for cover"}</div>
                <div className="mt-1.5 font-semibold">{shiftWhen(s.shift).day} <span className="num font-normal text-muted-foreground">{shiftWhen(s.shift).time}</span></div>
                <div className="text-sm">{s.shift.site.name}</div>
                {s.reason && <p className="mt-1 text-xs text-muted-foreground">“{s.reason}”</p>}
                {[...s.blocked, ...s.warnings].length > 0 && (
                  <ul className="mt-2 space-y-1 text-xs">
                    {s.blocked.map((m) => <li key={m} className="text-destructive">{m}</li>)}
                    {s.warnings.map((m) => <li key={m} className="flex items-start gap-1.5"><AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-warning" />{m}</li>)}
                  </ul>
                )}
                <div className={`mt-3 grid gap-2 ${s.named ? "grid-cols-2" : "grid-cols-1"}`}>
                  {s.named && <Button variant="outline" className="h-11" disabled={busy === s.id} onClick={() => act(s.id, "decline")}>Can&apos;t do it</Button>}
                  <Button className="h-11" disabled={busy === s.id || s.blocked.length > 0} onClick={() => act(s.id, "accept")}>Accept swap</Button>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}
      {active.length > 0 && (
        <section>
          <div className="eyebrow mb-2">Your swaps</div>
          <ul className="divide-y rounded-lg border bg-card">
            {active.map((s) => (
              <li key={s.id} className="flex items-center justify-between gap-3 p-3 text-sm" data-testid="swap-mine">
                <span className="min-w-0">
                  <span className="block font-medium">{shiftWhen(s.shift).day} · {s.shift.site.name}</span>
                  <span className="block text-xs text-muted-foreground">
                    {s.role === "from" ? `To ${s.toName ?? "anyone"}` : `From ${s.fromName}`} · {STATUS_TEXT[s.status] ?? s.status}
                  </span>
                </span>
                {s.role === "from" && (s.status === "REQUESTED" || s.status === "ACCEPTED") && (
                  <Button size="sm" variant="outline" className="h-11 shrink-0" disabled={busy === s.id} onClick={() => act(s.id, "cancel")}>Cancel</Button>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

/** "Ask to swap" on one of my confirmed shifts. */
export function AskSwap({ shiftId, pending }: { shiftId: string; pending: boolean }) {
  const { toast } = useToast();
  const refresh = useRefresh();
  const [open, setOpen] = React.useState(false);
  const [to, setTo] = React.useState("");
  const [reason, setReason] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const colleagues = useQuery<{ colleagues: { guardId: string; name: string }[] }>({
    queryKey: ["m-swap-colleagues", shiftId],
    queryFn: () => api(`/api/m/swaps/colleagues?shiftId=${shiftId}`),
    enabled: open,
  });

  if (pending) return <p className="mt-2 text-xs text-muted-foreground">Swap requested. See &ldquo;Your swaps&rdquo; above.</p>;
  if (!open) return <Button variant="outline" className="mt-3 h-11 w-full" onClick={() => setOpen(true)}><ArrowLeftRight className="h-4 w-4" /> Ask to swap</Button>;

  async function send() {
    setBusy(true);
    try {
      await api(`/api/m/swaps`, { method: "POST", body: JSON.stringify({ shiftId, toGuardId: to || null, reason: reason.trim() || null }) });
      toast({ title: "Swap requested", description: to ? "We've texted your colleague." : "Anyone who can work it will see it in their app.", variant: "success" });
      setOpen(false);
    } catch (e) {
      toast({ title: "Couldn't ask for a swap", description: e instanceof Error ? e.message : "", variant: "error" });
    } finally {
      setBusy(false);
      refresh();
    }
  }

  const list = colleagues.data?.colleagues ?? [];
  return (
    <div className="mt-3 space-y-2 rounded-md border p-3">
      <label className="block text-sm font-medium" htmlFor={`swap-to-${shiftId}`}>Who could take it?</label>
      <Select id={`swap-to-${shiftId}`} className="h-11 md:h-11" value={to} onChange={(e) => setTo(e.target.value)} disabled={colleagues.isLoading}>
        <option value="">Anyone who can work it</option>
        {list.map((c) => <option key={c.guardId} value={c.guardId}>{c.name}</option>)}
      </Select>
      {colleagues.data && list.length === 0 && <p className="text-xs text-muted-foreground">No one else is free and licensed for this shift right now, but you can still ask anyone.</p>}
      <Input placeholder="Reason (optional)" maxLength={300} className="h-11 md:h-11" value={reason} onChange={(e) => setReason(e.target.value)} />
      <p className="text-xs text-muted-foreground">You keep the shift until a manager approves the swap.</p>
      <div className="grid grid-cols-2 gap-2">
        <Button variant="outline" className="h-11" onClick={() => setOpen(false)}>Back</Button>
        <Button className="h-11" disabled={busy} onClick={send}>{busy ? "Sending…" : "Send request"}</Button>
      </div>
    </div>
  );
}
