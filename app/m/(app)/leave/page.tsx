"use client";
import * as React from "react";
import Link from "next/link";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, ChevronLeft } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { StatusBadge } from "@/components/shared/status-badge";
import { useToast } from "@/components/ui/toast";
import { api } from "@/lib/fetcher";
import { LEAVE_LABEL, LEAVE_TYPES } from "@/lib/scheduling/self-service";
import { shiftWhen } from "@/components/guard-app/shift-bits";

interface LeaveRow { id: string; type: string; status: string; note: string | null; startDate: string; endDate: string; days: number }
interface Clash { id: string; startAt: string; endAt: string; site: { name: string } }

const au = (s: string) => s.split("-").reverse().join("/");

export default function GuardLeave() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const list = useQuery<{ requests: LeaveRow[] }>({ queryKey: ["m-leave"], queryFn: () => api(`/api/m/leave`) });
  const [type, setType] = React.useState<string>("ANNUAL");
  const [from, setFrom] = React.useState("");
  const [to, setTo] = React.useState("");
  const [note, setNote] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [cancelling, setCancelling] = React.useState<string | null>(null);

  const rangeOk = Boolean(from && to && to >= from);
  const clashes = useQuery<{ clashes: Clash[] }>({
    queryKey: ["m-leave-clashes", from, to],
    queryFn: () => api(`/api/m/leave?from=${from}&to=${to}`),
    enabled: rangeOk,
  });

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      await api(`/api/m/leave`, { method: "POST", body: JSON.stringify({ type, startDate: from, endDate: to, note: note.trim() || null }) });
      toast({ title: "Leave requested", description: "You'll get a text when a manager decides.", variant: "success" });
      setFrom(""); setTo(""); setNote("");
      qc.invalidateQueries({ queryKey: ["m-leave"] });
    } catch (err) {
      toast({ title: "Couldn't request leave", description: err instanceof Error ? err.message : "", variant: "error" });
    } finally {
      setBusy(false);
    }
  }

  async function cancel(id: string) {
    if (!confirm("Cancel this leave request?")) return;
    setCancelling(id);
    try {
      await api(`/api/m/leave/${id}`, { method: "POST", body: JSON.stringify({ action: "cancel" }) });
      toast({ title: "Request cancelled", variant: "success" });
      qc.invalidateQueries({ queryKey: ["m-leave"] });
    } catch (err) {
      toast({ title: "Couldn't cancel", description: err instanceof Error ? err.message : "", variant: "error" });
    } finally {
      setCancelling(null);
    }
  }

  const c = clashes.data?.clashes ?? [];

  return (
    <div className="space-y-5">
      <Link href="/m/profile" className="-ml-1 inline-flex h-11 items-center gap-1 text-sm text-muted-foreground"><ChevronLeft className="h-4 w-4" /> Profile</Link>
      <h1 className="font-display text-2xl font-bold">Leave</h1>

      <form onSubmit={submit} className="space-y-3 rounded-lg border bg-card p-4">
        <div className="space-y-1">
          <Label htmlFor="lv-type">Type</Label>
          <Select id="lv-type" className="h-11 md:h-11" value={type} onChange={(e) => setType(e.target.value)}>
            {LEAVE_TYPES.map((t) => <option key={t} value={t}>{LEAVE_LABEL[t]}</option>)}
          </Select>
        </div>
        <div className="grid grid-cols-2 gap-2">
          <div className="space-y-1">
            <Label htmlFor="lv-from">First day</Label>
            <Input id="lv-from" type="date" className="h-11 md:h-11" required value={from} onChange={(e) => { setFrom(e.target.value); if (!to || to < e.target.value) setTo(e.target.value); }} />
          </div>
          <div className="space-y-1">
            <Label htmlFor="lv-to">Last day</Label>
            <Input id="lv-to" type="date" className="h-11 md:h-11" required min={from || undefined} value={to} onChange={(e) => setTo(e.target.value)} />
          </div>
        </div>
        <div className="space-y-1">
          <Label htmlFor="lv-note">Note (optional)</Label>
          <Textarea id="lv-note" rows={2} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Anything the office should know" />
        </div>
        {rangeOk && c.length > 0 && (
          <div className="rounded-md border border-warning/40 bg-warning/[0.07] p-3 text-sm" role="status">
            <div className="flex items-center gap-1.5 font-medium"><AlertTriangle className="h-4 w-4 text-warning" /> You&apos;re rostered on {c.length} shift{c.length === 1 ? "" : "s"} in this time</div>
            <ul className="mt-1.5 space-y-0.5 text-xs text-muted-foreground">
              {c.map((s) => <li key={s.id}>{shiftWhen(s).day} {shiftWhen(s).time} · {s.site.name}</li>)}
            </ul>
            <p className="mt-1.5 text-xs">Keep working them unless the office takes you off.</p>
          </div>
        )}
        <Button type="submit" className="h-12 w-full text-base" disabled={busy || !rangeOk}>{busy ? "Sending…" : "Request leave"}</Button>
      </form>

      <section>
        <div className="eyebrow mb-2">Your requests</div>
        {list.isLoading && <p className="text-muted-foreground">Loading…</p>}
        {list.data && list.data.requests.length === 0 && <p className="rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground">No leave requested yet.</p>}
        <ul className="space-y-2">
          {list.data?.requests.map((r) => (
            <li key={r.id} className="rounded-lg border bg-card p-3.5" data-testid="leave-row">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <div className="font-medium">{LEAVE_LABEL[r.type] ?? r.type}</div>
                  <div className="num text-sm text-muted-foreground">{r.startDate === r.endDate ? au(r.startDate) : `${au(r.startDate)} – ${au(r.endDate)}`} · {r.days} day{r.days === 1 ? "" : "s"}</div>
                </div>
                <StatusBadge status={r.status} />
              </div>
              {r.note && <p className="mt-1.5 text-xs text-muted-foreground">{r.note}</p>}
              {r.status === "PENDING" && (
                <Button variant="outline" className="mt-2 h-11 w-full" disabled={cancelling === r.id} onClick={() => cancel(r.id)}>Cancel request</Button>
              )}
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
