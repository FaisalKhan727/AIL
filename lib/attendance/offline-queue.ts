// Client-only: clock-ins, clock-outs and breaks pressed while the phone has
// no signal, kept in localStorage until they can be sent to
// /api/m/attendance/sync. Each entry has an id generated here, so sending
// the same entry twice (a reply lost on a flaky connection) is harmless.
import type { AttendanceOp } from "@/lib/attendance/rules";

export interface QueuedOp {
  id: string;
  op: AttendanceOp;
  shiftId: string;
  /** Device time the button was pressed, ISO. */
  at: string;
  lat?: number | null;
  lng?: number | null;
  accuracy?: number | null;
  siteName?: string;
}

export interface SyncResult { id: string; status: "applied" | "duplicate" | "rejected" | "retry"; message?: string }

const EVENT = "vigilo:offline-queue";
let userKey = "anon";

/** Queues are per signed-in person, so a shared phone never sends one person's actions as another's. */
export function setQueueUser(id: string | null | undefined) {
  userKey = id || "anon";
  notify();
}

const storageKey = () => `vigilo.attendance-queue.${userKey}`;

function read(): QueuedOp[] {
  try {
    const raw = localStorage.getItem(storageKey());
    const v = raw ? JSON.parse(raw) : [];
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

function write(ops: QueuedOp[]) {
  try {
    localStorage.setItem(storageKey(), JSON.stringify(ops));
  } catch {
    /* storage full or blocked: nothing more we can do */
  }
  notify();
}

function notify() {
  if (typeof window !== "undefined") window.dispatchEvent(new Event(EVENT));
}

export function queuedOps(): QueuedOp[] {
  if (typeof window === "undefined") return [];
  return read();
}

export function onQueueChange(fn: () => void): () => void {
  window.addEventListener(EVENT, fn);
  window.addEventListener("storage", fn);
  return () => {
    window.removeEventListener(EVENT, fn);
    window.removeEventListener("storage", fn);
  };
}

function newId(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) return crypto.randomUUID().replace(/-/g, "");
  return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`;
}

export function enqueue(op: Omit<QueuedOp, "id" | "at"> & { at?: string }): QueuedOp {
  const entry: QueuedOp = { ...op, id: newId(), at: op.at ?? new Date().toISOString() };
  write([...read(), entry]);
  return entry;
}

/** True when a fetch failed because there's no connection, not because the server said no. */
export function isNetworkError(e: unknown): boolean {
  return e instanceof TypeError || (typeof navigator !== "undefined" && navigator.onLine === false);
}

let flushing: Promise<SyncResult[]> | null = null;

/**
 * Send everything queued. Applied, duplicate and rejected entries leave the
 * queue (rejections are returned so the app can say why); anything not
 * answered stays for next time.
 */
export function flushQueue(): Promise<SyncResult[]> {
  if (flushing) return flushing;
  flushing = (async () => {
    const ops = read();
    if (!ops.length) return [];
    let results: SyncResult[];
    try {
      const res = await fetch("/api/m/attendance/sync", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(ops.map(({ siteName: _s, ...o }) => o)),
      });
      if (!res.ok) {
        // A batch the server can't read at all would otherwise retry forever.
        if (res.status === 400) {
          const body = await res.json().catch(() => ({}));
          write(read().filter((o) => !ops.some((x) => x.id === o.id)));
          return ops.map((o) => ({ id: o.id, status: "rejected" as const, message: body?.error }));
        }
        return [];
      }
      results = ((await res.json()) as { results: SyncResult[] }).results ?? [];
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
