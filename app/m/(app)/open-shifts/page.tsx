"use client";
import * as React from "react";
import Link from "next/link";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, ChevronLeft, MapPin } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useToast } from "@/components/ui/toast";
import { api } from "@/lib/fetcher";
import { shiftWhen } from "@/components/guard-app/shift-bits";

interface OpenShift {
  id: string;
  startAt: string;
  endAt: string;
  role: string | null;
  notes: string | null;
  site: { name: string; address: string };
  hours: number;
  warnings: string[];
  requested: boolean;
  offered: boolean;
}

export default function OpenShiftsPage() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const { data, isLoading, isError, refetch } = useQuery<{ shifts: OpenShift[]; needsApproval: boolean }>({
    queryKey: ["m-open-shifts"],
    queryFn: () => api(`/api/m/open-shifts`),
    refetchInterval: 30_000,
  });
  const [busy, setBusy] = React.useState<string | null>(null);

  async function act(s: OpenShift, action: "claim" | "withdraw") {
    setBusy(s.id);
    try {
      const r = await api<{ status?: string }>(`/api/m/open-shifts/${s.id}`, { method: "POST", body: JSON.stringify({ action }) });
      if (action === "withdraw") toast({ title: "Request withdrawn", variant: "success" });
      else if (r.status === "requested") toast({ title: "Request sent", description: "A manager will approve it. You'll get a text.", variant: "success" });
      else toast({ title: "Shift is yours", description: `${shiftWhen(s).day} · ${s.site.name}`, variant: "success" });
    } catch (e) {
      toast({ title: "Couldn't take this shift", description: e instanceof Error ? e.message : "", variant: "error" });
    } finally {
      setBusy(null);
      qc.invalidateQueries({ queryKey: ["m-open-shifts"] });
      qc.invalidateQueries({ queryKey: ["m-me"] });
      qc.invalidateQueries({ queryKey: ["m-shifts"] });
    }
  }

  return (
    <div className="space-y-4">
      <Link href="/m" className="-ml-1 inline-flex h-11 items-center gap-1 text-sm text-muted-foreground"><ChevronLeft className="h-4 w-4" /> Today</Link>
      <div>
        <h1 className="font-display text-2xl font-bold">Pick up shifts</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Open shifts in the next two weeks that fit your roster and licences.
          {data?.needsApproval ? " A manager approves each one." : " First in gets it."}
        </p>
      </div>

      {isError && (
        <p className="rounded-lg border p-4 text-sm">Couldn&apos;t load open shifts. <button className="underline" onClick={() => refetch()}>Try again</button></p>
      )}
      {isLoading && <p className="text-muted-foreground">Loading…</p>}
      {data && data.shifts.length === 0 && (
        <p className="rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground">No open shifts for you right now. You&apos;ll get a text when one is offered.</p>
      )}

      <ul className="space-y-3">
        {data?.shifts.map((s) => {
          const w = shiftWhen(s);
          return (
            <li key={s.id} className="rounded-lg border bg-card p-3.5" data-testid="open-shift">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <div className="font-semibold">{w.day}</div>
                  <div className="num text-sm text-muted-foreground">{w.time} · {s.hours} h</div>
                </div>
                {s.requested && <span className="rounded border border-warning/40 bg-warning/10 px-2 py-0.5 text-xs text-warning">Requested</span>}
                {s.offered && !s.requested && <span className="rounded border border-primary/30 bg-primary/10 px-2 py-0.5 text-xs">Offered to you</span>}
              </div>
              <div className="mt-2 text-sm font-medium">{s.site.name}{s.role ? <span className="font-normal text-muted-foreground"> · {s.role}</span> : null}</div>
              <div className="flex items-start gap-1.5 text-xs text-muted-foreground"><MapPin className="mt-0.5 h-3.5 w-3.5 shrink-0" />{s.site.address}</div>
              {s.notes && <p className="mt-2 rounded-md bg-muted/50 p-2 text-xs">{s.notes}</p>}
              {s.warnings.length > 0 && (
                <ul className="mt-2 space-y-1 rounded-md border border-warning/30 bg-warning/[0.06] p-2 text-xs">
                  {s.warnings.map((m) => <li key={m} className="flex items-start gap-1.5"><AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-warning" />{m}</li>)}
                </ul>
              )}
              {s.requested ? (
                <Button variant="outline" className="mt-3 h-11 w-full" disabled={busy === s.id} onClick={() => act(s, "withdraw")}>Withdraw request</Button>
              ) : (
                <Button className="mt-3 h-12 w-full text-base" disabled={busy === s.id} onClick={() => act(s, "claim")}>
                  {busy === s.id ? "Taking…" : data.needsApproval ? "Ask for this shift" : "Take this shift"}
                </Button>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
