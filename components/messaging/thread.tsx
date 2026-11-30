"use client";
import * as React from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useSession } from "next-auth/react";
import { AlertTriangle, CheckCircle2, Clock, CornerUpLeft, FileText, Loader2, MoreHorizontal, Paperclip, Send, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { ErrorState, Skeleton } from "@/components/ui/states";
import { useToast } from "@/components/ui/toast";
import { api } from "@/lib/fetcher";
import { fmtInTz } from "@/lib/date";
import { cn } from "@/lib/utils";
import { deliver, dropMessage, enqueueMessage, flushOutbox, newClientId, onOutboxChange, outbox, setOutboxUser, type OutboxEntry } from "@/lib/messaging/outbox";
import { useMessagingEvents } from "@/components/messaging/live";
import type { Attachment, ConversationDetail, MessagePage, Msg } from "@/components/messaging/types";

const EDIT_WINDOW_MS = 15 * 60_000;
const MAX_BODY = 4000;

function when(iso: string): string {
  const d = new Date(iso);
  const today = fmtInTz(new Date(), "yyyy-MM-dd");
  return fmtInTz(d, "yyyy-MM-dd") === today ? fmtInTz(d, "HH:mm") : fmtInTz(d, "d MMM, HH:mm");
}

function mergeMessages(list: Msg[], incoming: Msg[]): Msg[] {
  if (!incoming.length) return list;
  const map = new Map(list.map((m) => [m.id, m]));
  for (const m of incoming) map.set(m.id, m);
  return [...map.values()].sort((a, b) => a.seq - b.seq);
}

function useOutbox(conversationId: string): OutboxEntry[] {
  const [items, setItems] = React.useState<OutboxEntry[]>([]);
  React.useEffect(() => {
    const update = () => setItems(outbox(conversationId));
    update();
    return onOutboxChange(update);
  }, [conversationId]);
  return items;
}

export function Thread({ conversationId, viewer, style, className, header }: {
  conversationId: string;
  viewer: "ADMIN" | "GUARD";
  style?: React.CSSProperties;
  className?: string;
  header?: React.ReactNode;
}) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const { data: session } = useSession();
  const userId = session?.user?.id;
  React.useEffect(() => { if (userId) setOutboxUser(userId); }, [userId]);

  const detail = useQuery<ConversationDetail>({ queryKey: ["msg-conv", conversationId], queryFn: () => api(`/api/messaging/conversations/${conversationId}`) });
  const [messages, setMessages] = React.useState<Msg[]>([]);
  const [hasMore, setHasMore] = React.useState(false);
  const [loading, setLoading] = React.useState(true);
  const [loadError, setLoadError] = React.useState<string | null>(null);
  const [olderBusy, setOlderBusy] = React.useState(false);
  const serverTime = React.useRef<string | null>(null);
  const scroller = React.useRef<HTMLDivElement>(null);
  const stick = React.useRef(true);
  const pending = useOutbox(conversationId);
  const [replyTo, setReplyTo] = React.useState<Msg | null>(null);
  const [editing, setEditing] = React.useState<Msg | null>(null);
  const [selected, setSelected] = React.useState<string | null>(null);
  const [ackFor, setAckFor] = React.useState<Msg | null>(null);

  const load = React.useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const page = await api<MessagePage>(`/api/messaging/conversations/${conversationId}/messages?limit=50`);
      setMessages(page.messages);
      setHasMore(page.hasMore);
      serverTime.current = page.serverTime;
      stick.current = true;
    } catch (e) {
      setLoadError(e instanceof Error ? e.message : "This conversation couldn't be loaded.");
    } finally {
      setLoading(false);
    }
  }, [conversationId]);
  React.useEffect(() => { setMessages([]); setReplyTo(null); setEditing(null); load(); }, [load]);

  const newest = messages.length ? messages[messages.length - 1].seq : 0;
  const catchUp = React.useCallback(async () => {
    try {
      const qs = new URLSearchParams({ after: String(newest), limit: "100" });
      if (serverTime.current) qs.set("changedSince", serverTime.current);
      const page = await api<MessagePage>(`/api/messaging/conversations/${conversationId}/messages?${qs}`);
      serverTime.current = page.serverTime;
      setMessages((list) => mergeMessages(list, [...page.messages, ...page.changed]));
    } catch { /* next poll */ }
  }, [conversationId, newest]);

  useMessagingEvents((e) => {
    if (e.type === "poll") { catchUp(); return; }
    if (e.message.conversationId !== conversationId) return;
    setMessages((list) => mergeMessages(list, [e.message]));
  });

  // Keep the view pinned to the newest message unless the reader scrolled up.
  React.useLayoutEffect(() => {
    const el = scroller.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [messages.length, pending.length, loading]);

  // Mark read when something new from someone else is on screen.
  const lastReadSent = React.useRef(0);
  React.useEffect(() => {
    if (!newest || newest <= lastReadSent.current) return;
    const send = () => {
      if (document.visibilityState !== "visible") return;
      lastReadSent.current = newest;
      api(`/api/messaging/conversations/${conversationId}/read`, { method: "POST", body: JSON.stringify({ seq: newest }) })
        .then(() => {
          qc.invalidateQueries({ queryKey: ["msg-conversations"] });
          qc.invalidateQueries({ queryKey: ["msg-unread"] });
        })
        .catch(() => { lastReadSent.current = 0; });
    };
    send();
    document.addEventListener("visibilitychange", send);
    return () => document.removeEventListener("visibilitychange", send);
  }, [newest, conversationId, qc]);

  // Send anything written offline once there's a connection.
  React.useEffect(() => {
    const go = () => flushOutbox().then((n) => { if (n) catchUp(); });
    go();
    window.addEventListener("online", go);
    const t = setInterval(go, 30_000);
    return () => { window.removeEventListener("online", go); clearInterval(t); };
  }, [catchUp]);

  async function older() {
    if (!messages.length) return;
    setOlderBusy(true);
    const el = scroller.current;
    const before = el ? el.scrollHeight - el.scrollTop : 0;
    try {
      const page = await api<MessagePage>(`/api/messaging/conversations/${conversationId}/messages?before=${messages[0].seq}&limit=50`);
      stick.current = false;
      setMessages((list) => mergeMessages(list, page.messages));
      setHasMore(page.hasMore);
      requestAnimationFrame(() => { if (el) el.scrollTop = el.scrollHeight - before; });
    } catch (e) {
      toast({ title: "Couldn't load older messages", description: e instanceof Error ? e.message : "", variant: "error" });
    } finally {
      setOlderBusy(false);
    }
  }

  async function send(body: string, attachments: Attachment[], requiresAck: boolean): Promise<boolean> {
    stick.current = true;
    if (editing) {
      try {
        const r = await api<{ message: Msg }>(`/api/messaging/messages/${editing.id}`, { method: "PATCH", body: JSON.stringify({ body }) });
        setMessages((list) => mergeMessages(list, [r.message]));
        setEditing(null);
        return true;
      } catch (e) {
        toast({ title: "Couldn't save the edit", description: e instanceof Error ? e.message : "", variant: "error" });
        return false;
      }
    }
    const clientId = newClientId();
    if (attachments.length || requiresAck) {
      // Attachments and announcements need a connection (not queued).
      try {
        const r = await api<{ message: Msg }>(`/api/messaging/conversations/${conversationId}/messages`, {
          method: "POST",
          body: JSON.stringify({ clientId, body, replyToId: replyTo?.id, attachmentIds: attachments.map((a) => a.id), requiresAck }),
        });
        setMessages((list) => mergeMessages(list, [r.message]));
        setReplyTo(null);
        return true;
      } catch (e) {
        toast({ title: "Couldn't send", description: e instanceof Error ? e.message : "", variant: "error" });
        return false;
      }
    }
    const entry = enqueueMessage({ clientId, conversationId, body, replyToId: replyTo?.id ?? null });
    setReplyTo(null);
    const r = await deliver(entry);
    if (r.status === "sent") setMessages((list) => mergeMessages(list, [r.message as Msg]));
    if (r.status === "failed") toast({ title: "Couldn't send", description: r.error, variant: "error" });
    return true;
  }

  async function remove(m: Msg) {
    if (!confirm("Delete this message for everyone?")) return;
    try {
      const r = await api<{ message: Msg }>(`/api/messaging/messages/${m.id}`, { method: "DELETE" });
      setMessages((list) => mergeMessages(list, [r.message]));
      setSelected(null);
    } catch (e) {
      toast({ title: "Couldn't delete", description: e instanceof Error ? e.message : "", variant: "error" });
    }
  }

  async function acknowledge(m: Msg) {
    try {
      const r = await api<{ acknowledgedAt: string }>(`/api/messaging/messages/${m.id}/ack`, { method: "POST" });
      setMessages((list) => list.map((x) => (x.id === m.id ? { ...x, acknowledgedAt: r.acknowledgedAt, ackCount: x.ackCount + 1 } : x)));
      toast({ title: "Acknowledged", variant: "success" });
    } catch (e) {
      toast({ title: "Couldn't acknowledge", description: e instanceof Error ? e.message : "", variant: "error" });
    }
  }

  const d = detail.data;
  const showNames = d ? d.kind !== "DIRECT" : false;

  return (
    <div className={cn("flex min-h-0 flex-col", className)} style={style} data-testid="thread">
      {header}
      <div
        ref={scroller}
        className="min-h-0 flex-1 overflow-y-auto px-3 py-3"
        onScroll={(e) => {
          const el = e.currentTarget;
          stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
        }}
      >
        {loading ? (
          <Skeleton rows={4} />
        ) : loadError ? (
          <ErrorState message={loadError} onRetry={load} />
        ) : (
          <>
            {hasMore && (
              <div className="mb-3 text-center">
                <Button variant="ghost" size="sm" onClick={older} disabled={olderBusy}>{olderBusy ? "Loading…" : "Load older messages"}</Button>
              </div>
            )}
            {!messages.length && !pending.length && (
              <p className="py-10 text-center text-[13px] text-muted-foreground">
                {d?.kind === "ANNOUNCEMENT" ? "No announcements yet." : "No messages yet. Say hello."}
              </p>
            )}
            <ul className="space-y-2.5">
              {messages.map((m) => (
                <Bubble
                  key={m.id}
                  m={m}
                  showName={showNames && !m.mine}
                  selected={selected === m.id}
                  onSelect={() => setSelected(selected === m.id ? null : m.id)}
                  viewer={viewer}
                  onReply={d?.canPost ? () => { setReplyTo(m); setEditing(null); setSelected(null); } : undefined}
                  onEdit={m.mine && !m.deleted && Date.now() - Date.parse(m.createdAt) < EDIT_WINDOW_MS && m.body ? () => { setEditing(m); setReplyTo(null); setSelected(null); } : undefined}
                  onDelete={!m.deleted && (m.mine || viewer === "ADMIN") ? () => remove(m) : undefined}
                  onAck={() => acknowledge(m)}
                  onShowAcks={() => setAckFor(m)}
                />
              ))}
              {pending.map((p) => (
                <li key={p.clientId} className="flex flex-col items-end" data-testid="pending-message">
                  <div className={cn("max-w-[85%] whitespace-pre-wrap break-words rounded-lg px-3 py-2 text-[14px] opacity-70", p.error ? "border border-destructive/40 bg-destructive/5" : "bg-primary text-primary-foreground")}>{p.body}</div>
                  <div className="mt-0.5 flex items-center gap-1 text-[11px] text-muted-foreground">
                    {p.error ? (
                      <>
                        <AlertTriangle className="h-3 w-3 text-destructive" /> {p.error}
                        <button type="button" className="ml-1 underline" onClick={() => dropMessage(p.clientId)}>Remove</button>
                      </>
                    ) : (
                      <><Clock className="h-3 w-3" /> Saved on this device, will send when you&apos;re back online</>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          </>
        )}
      </div>
      {d && !d.canPost ? (
        <p className="border-t px-3 py-3 text-center text-[13px] text-muted-foreground">
          {d.kind === "ANNOUNCEMENT" ? "Only the office posts here." : "Messages between staff are turned off."}
        </p>
      ) : (
        <Composer
          key={editing?.id ?? "new"}
          conversationId={conversationId}
          initial={editing?.body ?? ""}
          editing={Boolean(editing)}
          replyTo={replyTo}
          canRequestAck={Boolean(d?.canRequestAck)}
          onCancel={() => { setEditing(null); setReplyTo(null); }}
          onSend={send}
        />
      )}
      {ackFor && <AckDialog message={ackFor} onClose={() => setAckFor(null)} />}
    </div>
  );
}

function Bubble({ m, showName, selected, onSelect, viewer, onReply, onEdit, onDelete, onAck, onShowAcks }: {
  m: Msg; showName: boolean; selected: boolean; onSelect: () => void; viewer: "ADMIN" | "GUARD";
  onReply?: () => void; onEdit?: () => void; onDelete?: () => void; onAck: () => void; onShowAcks: () => void;
}) {
  return (
    <li className={cn("flex flex-col", m.mine ? "items-end" : "items-start")} data-testid="message" data-seq={m.seq}>
      {showName && <span className="mb-0.5 px-1 text-[11px] font-medium text-muted-foreground">{m.sender.name}</span>}
      <div
        onClick={onSelect}
        className={cn(
          "max-w-[85%] rounded-lg px-3 py-2 text-left text-[14px] leading-snug",
          m.deleted ? "border border-dashed bg-transparent italic text-muted-foreground" : m.mine ? "bg-primary text-primary-foreground" : "border bg-card",
          m.requiresAck && !m.deleted && "border-l-4 border-l-warning",
        )}
      >
        {m.replyTo && !m.deleted && (
          <span className={cn("mb-1 block border-l-2 pl-2 text-[12px]", m.mine ? "border-primary-foreground/50 opacity-80" : "border-border text-muted-foreground")}>
            <span className="font-medium">{m.replyTo.senderName}</span> {m.replyTo.preview}
          </span>
        )}
        {m.deleted ? "Message deleted" : m.body && <span className="block whitespace-pre-wrap break-words">{m.body}</span>}
        {!m.deleted && m.attachments.length > 0 && (
          <span className="mt-1.5 flex flex-col gap-1.5">
            {m.attachments.map((a) =>
              a.mime.startsWith("image/") ? (
                <a key={a.id} href={a.url} target="_blank" rel="noopener noreferrer" onClick={(e) => e.stopPropagation()}>
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={a.url} alt={a.name} className="max-h-60 max-w-full rounded border object-contain" loading="lazy" />
                </a>
              ) : (
                <a key={a.id} href={a.url} onClick={(e) => e.stopPropagation()} className={cn("inline-flex items-center gap-1.5 rounded border px-2 py-1 text-[13px]", m.mine ? "border-primary-foreground/40" : "")}>
                  <FileText className="h-4 w-4 shrink-0" /> <span className="truncate">{a.name}</span> <span className="shrink-0 opacity-70">{Math.max(1, Math.round(a.size / 1000))} KB</span>
                </a>
              ),
            )}
          </span>
        )}
      </div>
      <div className="mt-0.5 flex items-center gap-2 px-1 text-[11px] text-muted-foreground">
        <span>{when(m.createdAt)}{m.editedAt && !m.deleted ? " · edited" : ""}</span>
        {(onReply || onEdit || onDelete) && (
          <button type="button" onClick={onSelect} aria-label="Message actions" aria-expanded={selected} className="rounded p-0.5 hover:bg-muted">
            <MoreHorizontal className="h-3.5 w-3.5" />
          </button>
        )}
        {m.requiresAck && !m.deleted && viewer === "GUARD" && (
          m.acknowledgedAt ? (
            <span className="inline-flex items-center gap-0.5 text-success"><CheckCircle2 className="h-3 w-3" /> Acknowledged {when(m.acknowledgedAt)}</span>
          ) : (
            <Button size="sm" className="h-7 px-2 text-[12px]" onClick={onAck} data-testid="ack-button">Acknowledge</Button>
          )
        )}
        {m.requiresAck && !m.deleted && viewer === "ADMIN" && (
          <button type="button" className="underline underline-offset-2" onClick={onShowAcks} data-testid="ack-status">{m.ackCount} acknowledged</button>
        )}
      </div>
      {selected && (onReply || onEdit || onDelete) && (
        <div className="mt-1 flex gap-1">
          {onReply && <Button size="sm" variant="outline" className="h-7 px-2 text-[12px]" onClick={onReply}><CornerUpLeft className="mr-1 h-3 w-3" />Reply</Button>}
          {onEdit && <Button size="sm" variant="outline" className="h-7 px-2 text-[12px]" onClick={onEdit}>Edit</Button>}
          {onDelete && <Button size="sm" variant="outline" className="h-7 px-2 text-[12px] text-destructive" onClick={onDelete}>Delete</Button>}
        </div>
      )}
    </li>
  );
}

function Composer({ initial, editing, replyTo, canRequestAck, onCancel, onSend }: {
  conversationId: string; initial: string; editing: boolean; replyTo: Msg | null; canRequestAck: boolean;
  onCancel: () => void; onSend: (body: string, attachments: Attachment[], requiresAck: boolean) => Promise<boolean>;
}) {
  const { toast } = useToast();
  const [body, setBody] = React.useState(initial);
  const [files, setFiles] = React.useState<Attachment[]>([]);
  const [uploading, setUploading] = React.useState(false);
  const [requiresAck, setRequiresAck] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const fileRef = React.useRef<HTMLInputElement>(null);

  async function upload(list: FileList | null) {
    if (!list?.length) return;
    setUploading(true);
    try {
      for (const f of Array.from(list).slice(0, 5 - files.length)) {
        const form = new FormData();
        form.append("file", f);
        const res = await fetch("/api/messaging/attachments", { method: "POST", body: form });
        const j = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(j?.error || `Upload failed (${res.status})`);
        setFiles((x) => [...x, j as Attachment]);
      }
    } catch (e) {
      toast({ title: "Couldn't attach the file", description: e instanceof Error ? e.message : "", variant: "error" });
    } finally {
      setUploading(false);
      if (fileRef.current) fileRef.current.value = "";
    }
  }

  async function submit(e?: React.FormEvent) {
    e?.preventDefault();
    const text = body.trim();
    if ((!text && !files.length) || busy) return;
    setBusy(true);
    const ok = await onSend(text, files, requiresAck);
    setBusy(false);
    if (ok) { setBody(""); setFiles([]); setRequiresAck(false); }
  }

  return (
    <form onSubmit={submit} className="border-t bg-card px-3 py-2" data-testid="composer">
      {(replyTo || editing) && (
        <div className="mb-1.5 flex items-center gap-2 rounded bg-muted px-2 py-1 text-[12px]">
          <span className="min-w-0 flex-1 truncate">{editing ? "Editing your message" : <>Replying to <span className="font-medium">{replyTo?.sender.name}</span>: {replyTo?.body}</>}</span>
          <button type="button" onClick={onCancel} aria-label="Cancel"><X className="h-3.5 w-3.5" /></button>
        </div>
      )}
      {files.length > 0 && (
        <div className="mb-1.5 flex flex-wrap gap-1.5">
          {files.map((f) => (
            <span key={f.id} className="inline-flex max-w-[12rem] items-center gap-1 rounded border px-1.5 py-0.5 text-[12px]">
              <span className="truncate">{f.name}</span>
              <button type="button" aria-label={`Remove ${f.name}`} onClick={() => setFiles((x) => x.filter((y) => y.id !== f.id))}><X className="h-3 w-3" /></button>
            </span>
          ))}
        </div>
      )}
      {canRequestAck && !editing && (
        <label className="mb-1.5 flex items-center gap-2 text-[13px]">
          <input type="checkbox" checked={requiresAck} onChange={(e) => setRequiresAck(e.target.checked)} data-testid="requires-ack" />
          Ask staff to acknowledge
        </label>
      )}
      <div className="flex items-end gap-2">
        {!editing && (
          <>
            <input ref={fileRef} type="file" accept="image/jpeg,image/png,image/webp,image/gif,application/pdf" multiple className="hidden" onChange={(e) => upload(e.target.files)} />
            <Button type="button" variant="ghost" size="icon" className="h-10 w-10 shrink-0" onClick={() => fileRef.current?.click()} disabled={uploading || files.length >= 5} aria-label="Attach a photo or PDF">
              {uploading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Paperclip className="h-4 w-4" />}
            </Button>
          </>
        )}
        <Textarea
          value={body}
          onChange={(e) => setBody(e.target.value.slice(0, MAX_BODY))}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !("ontouchstart" in window)) { e.preventDefault(); submit(); }
          }}
          rows={1}
          placeholder={editing ? "Edit message" : "Write a message"}
          aria-label="Message"
          className="max-h-40 min-h-10 flex-1 resize-none text-[14px]"
          data-testid="composer-input"
        />
        <Button type="submit" size="icon" className="h-10 w-10 shrink-0" disabled={busy || uploading || (!body.trim() && !files.length)} aria-label={editing ? "Save" : "Send"}>
          {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
        </Button>
      </div>
    </form>
  );
}

function AckDialog({ message, onClose }: { message: Msg; onClose: () => void }) {
  const q = useQuery<{ total: number; acknowledged: number; people: { guardId: string; name: string; acknowledgedAt: string | null }[] }>({
    queryKey: ["msg-acks", message.id],
    queryFn: () => api(`/api/messaging/messages/${message.id}/acks`),
    refetchInterval: 15_000,
  });
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 sm:items-center" role="dialog" aria-modal="true" aria-label="Acknowledgements" onClick={onClose}>
      <div className="max-h-[80vh] w-full max-w-md overflow-y-auto rounded-t-lg border bg-card p-4 sm:rounded-lg" onClick={(e) => e.stopPropagation()}>
        <div className="mb-3 flex items-center justify-between">
          <h2 className="text-[15px] font-semibold">Acknowledgements</h2>
          <button type="button" onClick={onClose} aria-label="Close"><X className="h-4 w-4" /></button>
        </div>
        {q.isLoading ? <Skeleton rows={3} /> : q.error ? <ErrorState message={(q.error as Error).message} onRetry={() => q.refetch()} /> : q.data && (
          <>
            <p className="mb-2 text-[13px] text-muted-foreground">{q.data.acknowledged} of {q.data.total} staff have acknowledged.</p>
            <ul className="divide-y text-[13px]" data-testid="ack-list">
              {q.data.people.map((p) => (
                <li key={p.guardId} className="flex items-center justify-between py-1.5">
                  <span>{p.name}</span>
                  {p.acknowledgedAt ? <span className="text-success">{when(p.acknowledgedAt)}</span> : <span className="text-muted-foreground">Not yet</span>}
                </li>
              ))}
              {!q.data.people.length && <li className="py-2 text-muted-foreground">No staff in this channel&apos;s audience right now.</li>}
            </ul>
          </>
        )}
      </div>
    </div>
  );
}
