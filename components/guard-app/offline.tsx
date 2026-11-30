"use client";
import * as React from "react";
import { useSession } from "next-auth/react";
import { useQueryClient } from "@tanstack/react-query";
import { CloudOff, RefreshCw } from "lucide-react";
import { useToast } from "@/components/ui/toast";
import { fmtInTz } from "@/lib/date";
import { flushQueue, onQueueChange, queuedOps, setQueueUser, type QueuedOp } from "@/lib/attendance/offline-queue";

const OP_LABEL: Record<QueuedOp["op"], string> = {
  "clock-in": "Clock in",
  "clock-out": "Clock out",
  "break-start": "Break start",
  "break-end": "Break end",
};
export const opLabel = (op: QueuedOp["op"]) => OP_LABEL[op];

export const SAVED_OFFLINE_MESSAGE = "Saved on this phone, will send when you're back online";

/** This phone's queued attendance actions, kept current. */
export function useQueuedOps(): QueuedOp[] {
  const [ops, setOps] = React.useState<QueuedOp[]>([]);
  React.useEffect(() => {
    const update = () => setOps(queuedOps());
    update();
    return onQueueChange(update);
  }, []);
  return ops;
}

export function useOnline(): boolean {
  const [online, setOnline] = React.useState(true);
  React.useEffect(() => {
    const update = () => setOnline(navigator.onLine);
    update();
    window.addEventListener("online", update);
    window.addEventListener("offline", update);
    return () => {
      window.removeEventListener("online", update);
      window.removeEventListener("offline", update);
    };
  }, []);
  return online;
}

/** Remove everything the service worker cached, e.g. on sign-out. */
export async function clearOfflineCache() {
  try {
    if (typeof caches === "undefined") return;
    const keys = await caches.keys();
    await Promise.all(keys.filter((k) => k.startsWith("vigilo-m-")).map((k) => caches.delete(k)));
  } catch {
    /* nothing cached */
  }
}

/**
 * Registers the staff app's service worker, and sends queued clock-ins,
 * clock-outs and breaks whenever the phone is back online.
 */
export function OfflineSync() {
  const { data: session } = useSession();
  const qc = useQueryClient();
  const { toast } = useToast();
  const userId = session?.user?.id;

  React.useEffect(() => {
    if (!userId) return;
    setQueueUser(userId);
  }, [userId]);

  React.useEffect(() => {
    if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return;
    navigator.serviceWorker
      .register("/m-sw.js", { scope: "/m" })
      .then(async () => {
        const reg = await navigator.serviceWorker.ready;
        // The page loaded before the worker was in control: hand it this
        // page's files so the app opens without a connection next time.
        const urls = [
          location.href,
          ...performance.getEntriesByType("resource").map((e) => e.name),
        ].filter((u) => u.startsWith(location.origin));
        reg.active?.postMessage({ type: "cache-urls", urls });
      })
      .catch(() => {
        /* offline viewing just isn't available */
      });
  }, []);

  const flush = React.useCallback(async () => {
    if (!userId || !queuedOps().length || !navigator.onLine) return;
    const results = await flushQueue();
    if (!results.length) return;
    const sent = results.filter((r) => r.status === "applied").length;
    const rejected = results.filter((r) => r.status === "rejected");
    if (sent) toast({ title: `Sent ${sent} saved action${sent === 1 ? "" : "s"}`, description: "Your clock times are with the office now.", variant: "success" });
    for (const r of rejected) toast({ title: "A saved action couldn't be sent", description: r.message || "Ask the office to enter it.", variant: "error" });
    qc.invalidateQueries({ queryKey: ["m-me"] });
    qc.invalidateQueries({ queryKey: ["m-shifts"] });
  }, [userId, qc, toast]);

  React.useEffect(() => {
    if (!userId) return;
    flush();
    const onOnline = () => flush();
    window.addEventListener("online", onOnline);
    const t = setInterval(flush, 30_000);
    return () => {
      window.removeEventListener("online", onOnline);
      clearInterval(t);
    };
  }, [userId, flush]);

  return null;
}

/** Under the header: no connection, and what's waiting to be sent. */
export function OfflineBanner() {
  const online = useOnline();
  const ops = useQueuedOps();
  if (online && !ops.length) return null;
  return (
    <div className="border-b bg-warning/10 px-4 py-2 text-xs" role="status" data-testid="offline-banner">
      <div className="flex items-center gap-2 font-medium">
        {online ? <RefreshCw className="h-3.5 w-3.5 animate-spin" /> : <CloudOff className="h-3.5 w-3.5" />}
        {online ? "Sending saved actions…" : "No connection. Showing what was last loaded."}
      </div>
      {ops.length > 0 && (
        <ul className="mt-1 space-y-0.5 text-muted-foreground">
          {ops.map((o) => (
            <li key={o.id}>
              <span className="font-medium text-foreground">{opLabel(o.op)} {fmtInTz(o.at, "HH:mm")}</span>{o.siteName ? ` · ${o.siteName}` : ""}. {SAVED_OFFLINE_MESSAGE}.
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
