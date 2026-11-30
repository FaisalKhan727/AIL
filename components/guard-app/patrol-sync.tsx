"use client";
import * as React from "react";
import { useSession } from "next-auth/react";
import { useQueryClient } from "@tanstack/react-query";
import { CloudOff } from "lucide-react";
import { useToast } from "@/components/ui/toast";
import { flushScans, onScanQueueChange, queuedScans, setScanQueueUser, type QueuedScan } from "@/lib/patrol/scan-queue";

/** This phone's checkpoint scans waiting to be sent, kept current. */
export function useQueuedScans(): QueuedScan[] {
  const [list, setList] = React.useState<QueuedScan[]>([]);
  React.useEffect(() => {
    const update = () => setList(queuedScans());
    update();
    return onScanQueueChange(update);
  }, []);
  return list;
}

/** Sends checkpoint scans saved offline whenever the phone is back online. */
export function PatrolSync() {
  const { data: session } = useSession();
  const qc = useQueryClient();
  const { toast } = useToast();
  const userId = session?.user?.id;

  React.useEffect(() => { if (userId) setScanQueueUser(userId); }, [userId]);

  const flush = React.useCallback(async () => {
    if (!userId || !queuedScans().length || !navigator.onLine) return;
    const results = await flushScans();
    const sent = results.filter((r) => r.status === "applied").length;
    if (sent) toast({ title: `Sent ${sent} saved scan${sent === 1 ? "" : "s"}`, description: "Your checkpoints are with the office now.", variant: "success" });
    for (const r of results.filter((x) => x.status === "rejected")) toast({ title: `A saved scan wasn't accepted${r.checkpoint ? `: ${r.checkpoint}` : ""}`, description: r.message || "Tell the office.", variant: "error" });
    if (results.some((r) => r.status !== "retry")) {
      qc.invalidateQueries({ queryKey: ["m-patrol"] });
      qc.invalidateQueries({ queryKey: ["m-work"] });
    }
  }, [userId, qc, toast]);

  React.useEffect(() => {
    if (!userId) return;
    flush();
    const onOnline = () => flush();
    window.addEventListener("online", onOnline);
    const t = setInterval(flush, 30_000);
    return () => { window.removeEventListener("online", onOnline); clearInterval(t); };
  }, [userId, flush]);

  return null;
}

/** "2 scans saved on this phone" note for the patrol screen. */
export function QueuedScansNote({ jobId }: { jobId?: string }) {
  const list = useQueuedScans().filter((q) => !jobId || !q.body.jobId || q.body.jobId === jobId);
  if (!list.length) return null;
  return (
    <div className="rounded-lg border border-warning/30 bg-warning/[0.06] px-3 py-2 text-xs" role="status" data-testid="queued-scans">
      <div className="flex items-center gap-1.5 font-medium"><CloudOff className="h-3.5 w-3.5" /> {list.length} scan{list.length === 1 ? "" : "s"} saved on this phone</div>
      <p className="mt-0.5 text-muted-foreground">{list.map((q) => q.label).join(", ")}. They&apos;ll be sent when you&apos;re back online.</p>
    </div>
  );
}
