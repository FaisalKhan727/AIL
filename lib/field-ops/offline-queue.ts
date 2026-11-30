// Client-only: field operations saved on the phone while it has no signal
// (welfare check-ins, occurrence book entries, visitor sign-ins, forms, panic
// alerts), kept in localStorage until they can be sent. Like the inspection
// queue (lib/inspections-queue.ts), every entry carries a client op id, so the
// server applies a replayed one once.

export interface QueuedFieldOp {
  id: string;
  kind: "welfare" | "occurrence" | "visitor" | "form" | "panic";
  url: string;
  body: Record<string, unknown> & { clientOpId: string };
  label: string;
  savedAt: string;
}

export interface FieldSyncResult { id: string; kind: QueuedFieldOp["kind"]; status: "applied" | "duplicate" | "rejected" | "retry"; message?: string; label: string; response?: unknown }

const EVENT = "vigilo:field-queue";
let userKey = "anon";

export function setFieldQueueUser(id: string | null | undefined) {
  userKey = id || "anon";
  notify();
}

const storageKey = () => `vigilo.field-queue.${userKey}`;

function read(): QueuedFieldOp[] {
  try {
    const raw = localStorage.getItem(storageKey());
    const v = raw ? JSON.parse(raw) : [];
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

function write(list: QueuedFieldOp[]): boolean {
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

export function queuedFieldOps(kind?: QueuedFieldOp["kind"]): QueuedFieldOp[] {
  if (typeof window === "undefined") return [];
  const all = read();
  return kind ? all.filter((q) => q.kind === kind) : all;
}

export function onFieldQueueChange(fn: () => void): () => void {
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

/** Keep an action on the phone. False when there wasn't room (photos are large). */
export function enqueueFieldOp(op: Omit<QueuedFieldOp, "id" | "savedAt">): boolean {
  const list = read().filter((x) => x.id !== op.body.clientOpId);
  return write([...list, { ...op, id: op.body.clientOpId, savedAt: new Date().toISOString() }]);
}

export function dropFieldOp(id: string) {
  write(read().filter((x) => x.id !== id));
}

/** True when a fetch failed because there's no connection, not because the server said no. */
export function isOffline(e: unknown): boolean {
  return e instanceof TypeError || (typeof navigator !== "undefined" && navigator.onLine === false);
}

/**
 * POST now; if the phone is offline (or the server can't be reached), keep it
 * to send later. Resolves to the server's JSON, or { queued: true }.
 * Throws the server's message for a refusal (4xx), which is never queued.
 */
export async function sendOrQueue(op: Omit<QueuedFieldOp, "id" | "savedAt">): Promise<{ queued: true } | { queued: false; data: unknown }> {
  const queue = () => {
    if (!enqueueFieldOp(op)) throw new Error("This phone is out of storage, so it couldn't be saved. Try again with a smaller photo, or when you have signal.");
    return { queued: true as const };
  };
  if (typeof navigator !== "undefined" && navigator.onLine === false) return queue();
  let res: Response;
  try {
    res = await fetch(op.url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(op.body) });
  } catch {
    return queue();
  }
  if (res.status >= 500 || res.status === 0) return queue();
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((data as { error?: string })?.error || `Request failed (${res.status})`);
  return { queued: false, data };
}

let flushing: Promise<FieldSyncResult[]> | null = null;

/**
 * Send everything queued, oldest first (panic alerts first of all). Sent,
 * duplicate and refused entries leave the queue; a server problem, a dropped
 * connection or a signed-out session keeps the entry for next time.
 */
export function flushFieldOps(kinds?: QueuedFieldOp["kind"][]): Promise<FieldSyncResult[]> {
  if (flushing) return flushing;
  flushing = (async () => {
    const out: FieldSyncResult[] = [];
    const list = read().filter((q) => !kinds || kinds.includes(q.kind)).sort((a, b) => Number(b.kind === "panic") - Number(a.kind === "panic") || a.savedAt.localeCompare(b.savedAt));
    for (const q of list) {
      let res: Response;
      try {
        res = await fetch(q.url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...q.body, offline: true }) });
      } catch {
        break;
      }
      if (res.status === 401 || res.status >= 500) { out.push({ id: q.id, kind: q.kind, status: "retry", label: q.label }); continue; }
      const body = await res.json().catch(() => ({}));
      if (res.ok) out.push({ id: q.id, kind: q.kind, status: body?.duplicate ? "duplicate" : "applied", label: q.label, response: body });
      else out.push({ id: q.id, kind: q.kind, status: "rejected", message: body?.error, label: q.label });
      dropFieldOp(q.id);
    }
    return out;
  })().finally(() => {
    flushing = null;
  });
  return flushing;
}
