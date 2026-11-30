"use client";
import * as React from "react";
import { useSession } from "next-auth/react";
import { useQueryClient } from "@tanstack/react-query";
import { useToast } from "@/components/ui/toast";
import { flushInspections, onInspectionQueueChange, queuedInspections, setInspectionQueueUser, type QueuedInspection } from "@/lib/inspections-queue";

/** This phone's inspections waiting to be sent, kept current. */
export function useQueuedInspections(): QueuedInspection[] {
  const [list, setList] = React.useState<QueuedInspection[]>([]);
  React.useEffect(() => {
    const update = () => setList(queuedInspections());
    update();
    return onInspectionQueueChange(update);
  }, []);
  return list;
}

/** Sends inspections saved offline whenever the phone is back online. */
export function InspectionSync() {
  const { data: session } = useSession();
  const qc = useQueryClient();
  const { toast } = useToast();
  const userId = session?.user?.id;

  React.useEffect(() => { if (userId) setInspectionQueueUser(userId); }, [userId]);

  const flush = React.useCallback(async () => {
    if (!userId || !queuedInspections().length || !navigator.onLine) return;
    const results = await flushInspections();
    const sent = results.filter((r) => r.status === "applied").length;
    if (sent) toast({ title: `Sent ${sent} saved inspection${sent === 1 ? "" : "s"}`, description: "They're with the office now.", variant: "success" });
    for (const r of results.filter((x) => x.status === "rejected")) toast({ title: "A saved inspection couldn't be sent", description: r.message || "Tell the office.", variant: "error" });
    if (results.some((r) => r.status === "applied" || r.status === "duplicate")) qc.invalidateQueries({ queryKey: ["m-inspections"] });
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
