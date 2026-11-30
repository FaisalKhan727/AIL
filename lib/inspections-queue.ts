// Client-only: inspections submitted while the phone has no signal, kept in
// localStorage until they can be sent to /api/m/inspections. Works like the
// attendance queue (lib/attendance/offline-queue.ts): each entry carries a
// client op id generated here, so sending one twice is harmless.

export interface QueuedInspection {
  id: string;
  savedAt: string;
  siteName: string;
  templateName: string;
  payload: Record<string, unknown> & { clientOpId: string };
}

export interface InspectionSyncResult { id: string; status: "applied" | "duplicate" | "rejected" | "retry"; message?: string; result?: string; score?: number }

const EVENT = "vigilo:inspection-queue";
let userKey = "anon";

export function setInspectionQueueUser(id: string | null | undefined) {
  userKey = id || "anon";
  notify();
}

const storageKey = () => `vigilo.inspection-queue.${userKey}`;

function read(): QueuedInspection[] {
  try {
    const raw = localStorage.getItem(storageKey());
    const v = raw ? JSON.parse(raw) : [];
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

/** False when the phone's storage is full (photos are large). */
function write(list: QueuedInspection[]): boolean {
  try {
    localStorage.setItem(storageKey(), JSON.stringify(list));
    return true;
  } catch {
    return false;
  } finally {
    notify();
  }
}

function notify() {
  if (typeof window !== "undefined") window.dispatchEvent(new Event(EVENT));
}

export function queuedInspections(): QueuedInspection[] {
  if (typeof window === "undefined") return [];
  return read();
}

export function onInspectionQueueChange(fn: () => void): () => void {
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

/** Keep an inspection on the phone. Returns false when there wasn't room. */
export function enqueueInspection(entry: Omit<QueuedInspection, "id" | "savedAt">): boolean {
  const list = read().filter((x) => x.id !== entry.payload.clientOpId);
  return write([...list, { ...entry, id: entry.payload.clientOpId, savedAt: new Date().toISOString() }]);
}

/** True when a fetch failed because there's no connection, not because the server said no. */
export function isOffline(e: unknown): boolean {
  return e instanceof TypeError || (typeof navigator !== "undefined" && navigator.onLine === false);
}

let flushing: Promise<InspectionSyncResult[]> | null = null;

/**
 * Send everything queued, oldest first. Sent, duplicate and refused entries
 * leave the queue (refusals are returned so the app can say why); a server
 * problem, a dropped connection or a signed-out session keeps the entry.
 */
export function flushInspections(): Promise<InspectionSyncResult[]> {
  if (flushing) return flushing;
  flushing = (async () => {
    const out: InspectionSyncResult[] = [];
    for (const q of read()) {
      let res: Response;
      try {
        res = await fetch("/api/m/inspections", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(q.payload) });
      } catch {
        break; // offline again: try later
      }
      if (res.status === 401 || res.status >= 500) { out.push({ id: q.id, status: "retry" }); continue; }
      const body = await res.json().catch(() => ({}));
      if (res.ok) out.push({ id: q.id, status: body?.duplicate ? "duplicate" : "applied", result: body?.result, score: body?.score });
      else out.push({ id: q.id, status: "rejected", message: body?.error });
      write(read().filter((x) => x.id !== q.id));
    }
    return out;
  })().finally(() => {
    flushing = null;
  });
  return flushing;
}
