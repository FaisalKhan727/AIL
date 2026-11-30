"use client";
import * as React from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/components/ui/toast";
import { api } from "@/lib/fetcher";
import { localInputToUtc, utcToLocalInput } from "@/lib/date";
import type { GuardShift } from "@/components/guard-app/shift-bits";

const STATUS_TEXT: Record<string, string> = {
  PENDING: "You've asked for these times to be fixed. Waiting for the office.",
  APPROVED: "Your time correction was approved.",
  DECLINED: "Your time correction was declined.",
  CANCELLED: "Your time correction was withdrawn.",
};

/** "Fix my times" on a past shift: propose start, finish and break, with a reason. */
export function FixTimes({ shift }: { shift: GuardShift }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [open, setOpen] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [start, setStart] = React.useState("");
  const [end, setEnd] = React.useState("");
  const [breakMins, setBreakMins] = React.useState("0");
  const [reason, setReason] = React.useState("");
  const [error, setError] = React.useState<string | null>(null);

  function begin() {
    setStart(utcToLocalInput(shift.workedStart ?? shift.clockInAt ?? shift.startAt));
    setEnd(utcToLocalInput(shift.workedEnd ?? shift.clockOutAt ?? shift.endAt));
    setBreakMins(String(shift.breakMins ?? 0));
    setReason("");
    setError(null);
    setOpen(true);
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    const mins = Number(breakMins);
    if (!start || !end) return setError("Enter a start and a finish time.");
    if (!Number.isInteger(mins) || mins < 0) return setError("Break minutes must be a whole number.");
    if (reason.trim().length < 3) return setError("Say briefly why the times need fixing.");
    setBusy(true);
    try {
      await api(`/api/m/adjustments`, {
        method: "POST",
        body: JSON.stringify({
          shiftId: shift.id,
          proposedStart: localInputToUtc(start).toISOString(),
          proposedEnd: localInputToUtc(end).toISOString(),
          proposedBreakMins: mins,
          reason: reason.trim(),
        }),
      });
      toast({ title: "Sent to the office", description: "They'll check your times and let you know.", variant: "success" });
      setOpen(false);
      qc.invalidateQueries({ queryKey: ["m-shifts"] });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't send that. Try again.");
    } finally {
      setBusy(false);
    }
  }

  const adj = shift.adjustment;
  return (
    <div className="mt-2">
      {adj && (
        <p className="text-xs text-muted-foreground" data-testid="adjustment-status">
          {STATUS_TEXT[adj.status] ?? adj.status}
          {adj.decisionNote ? ` “${adj.decisionNote}”` : ""}
        </p>
      )}
      {shift.canRequestAdjustment && !open && (
        <Button variant="outline" className="mt-2 h-10 w-full" onClick={begin}>Fix my times</Button>
      )}
      {open && (
        <form onSubmit={submit} className="mt-3 space-y-3 rounded-md border bg-muted/30 p-3" aria-label="Fix my times">
          <div className="grid grid-cols-1 gap-3">
            <div className="space-y-1">
              <Label htmlFor={`fs-${shift.id}`}>Started</Label>
              <Input id={`fs-${shift.id}`} name="start" type="datetime-local" value={start} onChange={(e) => setStart(e.target.value)} required />
            </div>
            <div className="space-y-1">
              <Label htmlFor={`fe-${shift.id}`}>Finished</Label>
              <Input id={`fe-${shift.id}`} name="end" type="datetime-local" value={end} onChange={(e) => setEnd(e.target.value)} required />
            </div>
            <div className="space-y-1">
              <Label htmlFor={`fb-${shift.id}`}>Unpaid break (minutes)</Label>
              <Input id={`fb-${shift.id}`} name="break" type="number" inputMode="numeric" min={0} max={600} value={breakMins} onChange={(e) => setBreakMins(e.target.value)} />
            </div>
            <div className="space-y-1">
              <Label htmlFor={`fr-${shift.id}`}>What happened?</Label>
              <Textarea id={`fr-${shift.id}`} name="reason" rows={2} maxLength={500} placeholder="e.g. Forgot to clock out, left at 22:15" value={reason} onChange={(e) => setReason(e.target.value)} />
            </div>
          </div>
          {error && <p className="text-sm text-red-700" role="alert">{error}</p>}
          <div className="grid grid-cols-2 gap-2">
            <Button type="button" variant="outline" onClick={() => setOpen(false)}>Cancel</Button>
            <Button type="submit" disabled={busy}>{busy ? "Sending…" : "Send to office"}</Button>
          </div>
        </form>
      )}
    </div>
  );
}
