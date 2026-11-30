// Client-only: messages written while the phone has no signal, kept in
// localStorage until they can be sent (same approach as the attendance
// queue in lib/attendance/offline-queue.ts). Each entry carries the
// clientId it will be sent with, so sending it twice (a reply lost on a
// flaky connection) still creates one message.

export interface OutboxEntry {
  clientId: string;
  conversationId: string;
  body: string;
  replyToId?: string | null;
  createdAt: string;
  /** Set when the server refused it (it stays visible so the person can copy it). */
  error?: string;
}

const EVENT = "vigilo:message-outbox";
let userKey = "anon";

/** Per signed-in person, so a shared phone never sends one person's messages as another's. */
export function setOutboxUser(id: string | null | undefined) {
  userKey = id || "anon";
  notify();
}

const storageKey = () => `vigilo.message-outbox.${userKey}`;

function read(): OutboxEntry[] {
  try {
    const raw = localStorage.getItem(storageKey());
    const v = raw ? JSON.parse(raw) : [];
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

function write(list: OutboxEntry[]) {
  try {
    localStorage.setItem(storageKey(), JSON.stringify(list));
  } catch {
    /* storage full or blocked */
  }
  notify();
}

function notify() {
  if (typeof window !== "undefined") window.dispatchEvent(new Event(EVENT));
}

export function outbox(conversationId?: string): OutboxEntry[] {
  if (typeof window === "undefined") return [];
  const all = read();
  return conversationId ? all.filter((e) => e.conversationId === conversationId) : all;
}

export function onOutboxChange(fn: () => void): () => void {
  window.addEventListener(EVENT, fn);
  window.addEventListener("storage", fn);
  return () => {
    window.removeEventListener(EVENT, fn);
    window.removeEventListener("storage", fn);
  };
}

export function newClientId(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) return crypto.randomUUID();
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 14)}`;
}

export function enqueueMessage(e: Omit<OutboxEntry, "createdAt">): OutboxEntry {
  const entry: OutboxEntry = { ...e, createdAt: new Date().toISOString() };
  write([...read().filter((x) => x.clientId !== e.clientId), entry]);
  return entry;
}

export function dropMessage(clientId: string) {
  write(read().filter((x) => x.clientId !== clientId));
}

function markFailed(clientId: string, error: string) {
  write(read().map((x) => (x.clientId === clientId ? { ...x, error } : x)));
}

export type SendOutcome = { status: "sent"; message: unknown } | { status: "queued" } | { status: "failed"; error: string };

/** Send one entry. Network failures leave it queued; a refusal from the server marks it failed. */
export async function deliver(e: OutboxEntry): Promise<SendOutcome> {
  let res: Response;
  try {
    res = await fetch(`/api/messaging/conversations/${encodeURIComponent(e.conversationId)}/messages`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ clientId: e.clientId, body: e.body, replyToId: e.replyToId || undefined }),
    });
  } catch {
    return { status: "queued" };
  }
  if (res.status >= 500 || res.status === 429 || res.status === 503) return { status: "queued" };
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    const error = typeof body?.error === "string" ? body.error : `Couldn't send (${res.status})`;
    markFailed(e.clientId, error);
    return { status: "failed", error };
  }
  dropMessage(e.clientId);
  return { status: "sent", message: body.message };
}

let flushing: Promise<number> | null = null;

/** Send everything still waiting (oldest first). Returns how many went. */
export function flushOutbox(): Promise<number> {
  if (flushing) return flushing;
  flushing = (async () => {
    let sent = 0;
    for (const e of read().filter((x) => !x.error)) {
      const r = await deliver(e);
      if (r.status === "sent") sent++;
      if (r.status === "queued") break;
    }
    return sent;
  })().finally(() => {
    flushing = null;
  });
  return flushing;
}
