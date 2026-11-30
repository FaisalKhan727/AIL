"use client";
// Staff app safety: the panic button in the header, the welfare check-in
// banner, and the sync that sends field actions saved offline.
import * as React from "react";
import { useSession } from "next-auth/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { HeartPulse, ShieldAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/components/ui/toast";
import { api } from "@/lib/fetcher";
import { fmtInTz } from "@/lib/date";
import { cn } from "@/lib/utils";
import { getPosition } from "@/components/guard-app/shift-bits";
import { enqueueFieldOp, flushFieldOps, newOpId, onFieldQueueChange, queuedFieldOps, sendOrQueue, setFieldQueueUser, type QueuedFieldOp } from "@/lib/field-ops/offline-queue";

interface Safety {
  enabled: boolean;
  shift: { id: string; siteId: string; siteName: string } | null;
  welfare: { dueAt: string; stage: "UPCOMING" | "DUE" | "REMIND" | "ESCALATE"; intervalMins: number; lastCheckAt: string | null; minutesLate: number } | null;
  panic: { id: string; status: string; triggeredAt: string; acknowledgedAt: string | null; acknowledgedBy: string | null } | null;
}

export function useSafety() {
  return useQuery<Safety>({ queryKey: ["m-safety"], queryFn: () => api(`/api/m/safety`), refetchInterval: 20_000 });
}

export function useFieldQueue(kind?: QueuedFieldOp["kind"]): QueuedFieldOp[] {
  const [list, setList] = React.useState<QueuedFieldOp[]>([]);
  React.useEffect(() => {
    const update = () => setList(queuedFieldOps(kind));
    update();
    return onFieldQueueChange(update);
  }, [kind]);
  return list;
}

/** Sends field actions saved offline: at once when back online, panic alerts every 5 seconds, the rest every 30. */
export function FieldOpsSync() {
  const { data: session } = useSession();
  const qc = useQueryClient();
  const { toast } = useToast();
  const userId = session?.user?.id;
  React.useEffect(() => { if (userId) setFieldQueueUser(userId); }, [userId]);

  const flush = React.useCallback(async (kinds?: QueuedFieldOp["kind"][]) => {
    if (!userId || !queuedFieldOps().length) return;
    const results = await flushFieldOps(kinds);
    const sent = results.filter((r) => r.status === "applied");
    if (sent.some((r) => r.kind === "panic")) toast({ title: "Panic alert sent", description: "The office has been alerted.", variant: "success" });
    const other = sent.filter((r) => r.kind !== "panic");
    if (other.length) toast({ title: `Sent ${other.length} saved item${other.length === 1 ? "" : "s"}`, description: other.map((r) => r.label).slice(0, 3).join(", "), variant: "success" });
    for (const r of results.filter((x) => x.status === "rejected")) toast({ title: `Couldn't send: ${r.label}`, description: r.message || "Tell the office.", variant: "error" });
    if (results.some((r) => r.status !== "retry")) {
      qc.invalidateQueries({ queryKey: ["m-safety"] });
      qc.invalidateQueries({ queryKey: ["m-site"] });
    }
  }, [userId, qc, toast]);

  React.useEffect(() => {
    if (!userId) return;
    flush();
    const onOnline = () => flush();
    window.addEventListener("online", onOnline);
    const all = setInterval(() => flush(), 30_000);
    const panic = setInterval(() => { if (queuedFieldOps("panic").length) flush(["panic"]); }, 5_000);
    return () => { window.removeEventListener("online", onOnline); clearInterval(all); clearInterval(panic); };
  }, [userId, flush]);
  return null;
}

/** The SOS button in the staff app header (security module only). */
export function PanicButton() {
  const { data } = useSafety();
  const qc = useQueryClient();
  const queued = useFieldQueue("panic");
  const [open, setOpen] = React.useState(false);
  const [note, setNote] = React.useState("");
  const [sending, setSending] = React.useState(false);
  const [sentAt, setSentAt] = React.useState<string | null>(null);
  if (!data?.enabled) return null;
  const active = data.panic && data.panic.status !== "RESOLVED" ? data.panic : null;

  async function send() {
    setSending(true);
    const at = new Date().toISOString();
    const clientOpId = newOpId();
    // Save first, so a dropped connection or a closed app still sends it later.
    const fix = await getPosition();
    const body = { clientOpId, at, lat: fix?.lat ?? null, lng: fix?.lng ?? null, accuracy: fix?.accuracy ?? null, note: note.trim() || null };
    enqueueFieldOp({ kind: "panic", url: "/api/m/safety/panic", body, label: "Panic alert" });
    setSentAt(at);
    await flushFieldOps(["panic"]);
    await qc.invalidateQueries({ queryKey: ["m-safety"] });
    setSending(false);
  }

  const pending = queued.length > 0;
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className={cn("ml-auto flex h-9 items-center gap-1.5 rounded-md border border-destructive bg-destructive px-3 text-[13px] font-semibold text-white", active && "animate-pulse")}
        aria-label="Panic alarm"
        data-testid="panic-button"
      >
        <ShieldAlert className="h-4 w-4" /> SOS
      </button>
      <Dialog open={open} onOpenChange={(v) => { setOpen(v); if (!v) { setNote(""); setSentAt(null); } }}>
        <DialogContent className="content-start">
          {active || sentAt || pending ? (
            <>
              <DialogHeader>
                <DialogTitle>{active?.acknowledgedAt ? "Help is on the way" : pending ? "Sending your alert…" : "Alert sent"}</DialogTitle>
                <DialogDescription>
                  {active?.acknowledgedAt
                    ? `${active.acknowledgedBy ?? "The office"} acknowledged your alert at ${fmtInTz(active.acknowledgedAt, "HH:mm")}.`
                    : pending
                      ? "No connection yet. The app keeps trying every few seconds. If you can, call your manager or 000."
                      : "The office has been alerted with your location. Waiting for someone to acknowledge it."}
                </DialogDescription>
              </DialogHeader>
              <p className="rounded-md border border-destructive/40 bg-destructive/[0.06] p-3 text-sm" data-testid="panic-state">
                {active ? `Alert raised ${fmtInTz(active.triggeredAt, "HH:mm")} · ${active.acknowledgedAt ? "acknowledged" : "waiting for acknowledgement"}` : pending ? "Saved on this phone, sending…" : "Sent"}
              </p>
              {/* What's shown may be out of date offline: pressing again is always possible (repeats join the open alert). */}
              <Button variant="destructive" className="h-12 w-full" disabled={sending} onClick={send} data-testid="panic-again">
                <ShieldAlert className="h-5 w-5" /> {sending ? "Sending…" : "Send the alert again"}
              </Button>
              <DialogFooter>
                <Button asChild variant="outline" className="h-11"><a href="tel:000">Call 000</a></Button>
                <Button className="h-11" onClick={() => setOpen(false)}>Close</Button>
              </DialogFooter>
            </>
          ) : (
            <>
              <DialogHeader>
                <DialogTitle>Send a panic alert?</DialogTitle>
                <DialogDescription>Your managers are alerted straight away with your location. If you&apos;re in immediate danger, also call 000.</DialogDescription>
              </DialogHeader>
              <Textarea placeholder="Anything they should know (optional)" value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} />
              <Button variant="destructive" className="h-14 w-full text-base" disabled={sending} onClick={send} data-testid="panic-send">
                <ShieldAlert className="h-5 w-5" /> {sending ? "Sending…" : "Send panic alert"}
              </Button>
              <p className="text-xs text-muted-foreground">Location is taken once, when you send the alert. Man-down detection needs the native app.</p>
            </>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}

/** The welfare check-in prompt: shown from 10 minutes before a check is due until it's answered. */
export function WelfareBanner() {
  const { data } = useSafety();
  const qc = useQueryClient();
  const { toast } = useToast();
  const queued = useFieldQueue("welfare");
  const [busy, setBusy] = React.useState(false);
  const [, tick] = React.useState(0);
  React.useEffect(() => { const t = setInterval(() => tick((n) => n + 1), 30_000); return () => clearInterval(t); }, []);
  const w = data?.welfare;
  if (!data?.enabled || !w) return null;
  // An answer saved on this phone after the check fell due counts locally.
  const answered = queued.some((q) => String(q.body.at ?? "") >= new Date(new Date(w.dueAt).getTime() - w.intervalMins * 60_000).toISOString());
  const soon = new Date(w.dueAt).getTime() - Date.now() <= 10 * 60_000;
  if (answered || (!soon && w.stage === "UPCOMING")) return null;
  const overdue = w.stage === "REMIND" || w.stage === "ESCALATE" || (w.stage === "DUE");

  async function checkIn() {
    setBusy(true);
    try {
      const fix = await getPosition();
      const r = await sendOrQueue({ kind: "welfare", url: "/api/m/safety/check-in", body: { clientOpId: newOpId(), at: new Date().toISOString(), lat: fix?.lat ?? null, lng: fix?.lng ?? null }, label: "Welfare check-in" });
      toast({ title: r.queued ? "Check-in saved on this phone" : "Thanks, you're checked in", description: r.queued ? "It will send when you're back online." : `Next check in ${w!.intervalMins} minutes.`, variant: "success" });
      await qc.invalidateQueries({ queryKey: ["m-safety"] });
    } catch (e) {
      toast({ title: "Couldn't check in", description: e instanceof Error ? e.message : "", variant: "error" });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className={cn("flex items-center gap-3 border-t px-4 py-2.5 text-sm", overdue ? "bg-destructive/[0.08]" : "bg-warning/10")} data-testid="welfare-banner">
      <HeartPulse className={cn("h-5 w-5 shrink-0", overdue ? "text-destructive" : "text-warning")} />
      <span className="flex-1 leading-snug">
        <span className="block font-medium">{overdue ? `Welfare check-in overdue${w.minutesLate ? ` (${w.minutesLate} min)` : ""}` : `Welfare check-in due ${fmtInTz(w.dueAt, "HH:mm")}`}</span>
        <span className="block text-xs text-muted-foreground">{data.shift?.siteName} · every {w.intervalMins} min</span>
      </span>
      <Button className="h-10 shrink-0" disabled={busy} onClick={checkIn} data-testid="welfare-ok">{busy ? "Sending…" : "I'm OK"}</Button>
    </div>
  );
}
