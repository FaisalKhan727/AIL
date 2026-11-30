// Client-only: checkpoint scans made while the phone has no signal, kept in
// localStorage until they can be sent to /api/m/patrol/sync. Works like the
// attendance queue (lib/attendance/offline-queue.ts): each scan carries an op
// id generated here, so sending it twice is harmless.
import type { ScanBody } from "@/lib/patrol/scan-schema";

export interface QueuedScan {
  id: string; // also the op id sent to the server
  savedAt: string;
  label: string; // what the guard sees in the banner
  body: ScanBody & { opId: string; at: string };
}
export interface ScanSyncResult { id: string; status: "applied" | "duplicate" | "rejected" | "retry"; message?: string; checkpoint?: string }

const EVENT = "vigilo:patrol-queue";
let userKey = "anon";

export function setScanQueueUser(id: string | null | undefined) {
  userKey = id || "anon";
  notify();
}

const storageKey = () => `vigilo.patrol-queue.${userKey}`;

function read(): QueuedScan[] {
  try {
    const raw = localStorage.getItem(storageKey());
    const v = raw ? JSON.parse(raw) : [];
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

function write(list: QueuedScan[]): boolean {
  try {
    localStorage.setItem(storageKey(), JSON.stringify(list));
    return true;
  } catch {
    return false; // storage full (photos are large)
  } finally {
    notify();
  }
}

function notify() {
  if (typeof window !== "undefined") window.dispatchEvent(new Event(EVENT));
}

export function queuedScans(): QueuedScan[] {
  return typeof window === "undefined" ? [] : read();
}

export function onScanQueueChange(fn: () => void): () => void {
  window.addEventListener(EVENT, fn);
  window.addEventListener("storage", fn);
  return () => {
    window.removeEventListener(EVENT, fn);
    window.removeEventListener("storage", fn);
  };
}

export function newOpId(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) return crypto.randomUUID().replace(/-/g, "");
  return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`;
}

/** Keep a scan for later. False when the phone's storage is full. */
export function enqueueScan(body: ScanBody, label: string): QueuedScan | null {
  const opId = body.opId || newOpId();
  const entry: QueuedScan = { id: opId, savedAt: new Date().toISOString(), label, body: { ...body, opId, at: body.at || new Date().toISOString() } };
  return write([...read(), entry]) ? entry : null;
}

export function isNetworkError(e: unknown): boolean {
  return e instanceof TypeError || (typeof navigator !== "undefined" && navigator.onLine === false);
}

let flushing: Promise<ScanSyncResult[]> | null = null;

/** Send everything queued; answered scans leave the queue, "retry" ones stay. */
export function flushScans(): Promise<ScanSyncResult[]> {
  if (flushing) return flushing;
  flushing = (async () => {
    const list = read();
    if (!list.length) return [];
    let results: ScanSyncResult[];
    try {
      const res = await fetch("/api/m/patrol/sync", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(list.map((q) => q.body)) });
      if (!res.ok) {
        if (res.status === 400) {
          const body = await res.json().catch(() => ({}));
          write(read().filter((o) => !list.some((x) => x.id === o.id)));
          return list.map((o) => ({ id: o.id, status: "rejected" as const, message: body?.error }));
        }
        return [];
      }
      results = ((await res.json()) as { results: ScanSyncResult[] }).results ?? [];
    } catch {
      return [];
    }
    const done = new Set(results.filter((r) => r.status !== "retry").map((r) => r.id));
    write(read().filter((o) => !done.has(o.id)));
    return results;
  })().finally(() => {
    flushing = null;
  });
  return flushing;
}
